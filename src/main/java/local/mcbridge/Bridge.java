package local.mcbridge;

import com.google.gson.*;
import local.mcbridge.mixin.ActionAccess;
import com.sun.net.httpserver.HttpServer;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.*;
import net.minecraft.client.gui.components.AbstractWidget;
import net.minecraft.client.gui.components.events.ContainerEventHandler;
import net.minecraft.client.gui.components.events.GuiEventListener;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.screens.inventory.AbstractContainerScreen;
import org.lwjgl.sdl.SDLMouse;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.inventory.ContainerInput;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.HitResult;
import org.lwjgl.sdl.SDLVideo;
import net.minecraft.client.gui.screens.ConnectScreen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.gui.screens.multiplayer.JoinMultiplayerScreen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.ServerList;
import net.minecraft.client.multiplayer.resolver.ServerAddress;
import net.minecraft.client.resources.language.I18n;
import net.minecraft.network.chat.Component;
import net.minecraft.client.gui.screens.inventory.CreativeModeInventoryScreen;
import net.minecraft.util.Mth;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.item.ItemStack;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;

/** All game state is accessed on the game thread; the HTTP worker only queues jobs. */
public class Bridge implements ClientModInitializer {
    private static final Gson JSON = new GsonBuilder().serializeNulls().create();
    private static final Queue<Job> JOBS = new ConcurrentLinkedQueue<>();
    private static final Queue<CompletableFuture<JsonObject>> INVENTORY_RESULTS=new ArrayDeque<>();
    private static final int MAX_PENDING = 64;
    private static boolean enabled;
    private static HttpServer server;
    private static ExecutorService workers;
    private static Path gameDir;
    private static IdleDeadline idle;
    private static long tick, frame;
    private static volatile long lastTickNs, lastFrameNs;
    private static volatile JsonObject graphics;
    private static final long START=System.nanoTime();

    // No Minecraft or SDL calls here. The HTTP worker can diagnose a blocked render thread.
    private static JsonObject pulse() {
        long now=System.nanoTime(), t=lastTickNs, f=lastFrameNs;
        long tickAge=(now-(t==0?START:t))/1_000_000,frameAge=(now-(f==0?START:f))/1_000_000;
        return obj("ok",true,"bridgeProtocol",2,"pid",ProcessHandle.current().pid(),"tickAgeMs",Math.max(0,tickAge),
            "frameAgeMs",Math.max(0,frameAge),"firstTick",t!=0,"firstFrame",f!=0,
            "stalled",t!=0&&f!=0&&(tickAge>=2000||frameAge>=2000),"graphics",graphics);
    }

    private static void identifyDevice() {
        if(graphics!=null)return;
        var device=com.mojang.blaze3d.systems.RenderSystem.tryGetDevice();
        if(device==null)return;
        var info=device.getDeviceInfo();
        String name=info.name(), vendor=info.vendorName();
        boolean rtx=vendor.toUpperCase(Locale.ROOT).contains("NVIDIA")&&name.toUpperCase(Locale.ROOT).contains("RTX");
        boolean windows=System.getProperty("os.name","").startsWith("Windows");
        graphics=obj("name",name,"vendor",vendor,"type",info.type().name(),"driver",info.driverInfo(),
            "backend",info.backendName(),"rtx",rtx,"windows",windows,
            "captureProfile",rtx&&windows?"windows-rtx":"standard");
    }
    static boolean windowsRtx() {
        var info=graphics;
        return info!=null&&info.get("rtx").getAsBoolean()&&info.get("windows").getAsBoolean();
    }
    private static final Deque<String> feedback = new ArrayDeque<>();
    private static final Events events=new Events();
    static boolean enabled(){return enabled;}
    static void recordEvent(String type,Component value){events.add(tick,type,value);}
    private static final String session = UUID.randomUUID().toString();
    private static boolean turning, turnLinear;
    private static long turnStart, turnNanos;
    private static double turnYaw, turnPitch, turnedYaw, turnedPitch;
    private static long cursor;
    private static Object connection;

    public static void systemMessage(net.minecraft.network.chat.Component text) {
        if (!enabled) return;
        String value = text.getString();
        if (feedback.size() >= 32) feedback.removeFirst();
        feedback.addLast(value.substring(0,Math.min(1024,value.length())));
        cursor++;
    }
    private record Job(JsonObject request, CompletableFuture<JsonObject> result, long deadline) {}

    @Override public void onInitializeClient() {
        // Installing this jar in a normal profile never enables automation implicitly.
        if (!Boolean.getBoolean("mcbridge.dedicated")) return;
        try {
            gameDir = FabricLoader.getInstance().getGameDir().toAbsolutePath();
            idle = new IdleDeadline(Integer.getInteger("mcbridge.idleSeconds", 1800), System.nanoTime());
            FrameCapture.init(gameDir);
            String token = Files.readString(gameDir.resolve("bridge-token.txt")).trim();
            if (token.length() < 32) throw new IllegalArgumentException("Bridge token must have at least 32 characters");
            int port = Integer.getInteger("mcbridge.port", 25580);
            HttpServer http = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 8);
            server=http;
            workers=Executors.newFixedThreadPool(4, r -> {Thread t = new Thread(r, "mcbridge-http"); t.setDaemon(true); return t;});
            http.setExecutor(workers);
            http.createContext("/rpc", ex -> {
                int code = 200;
                JsonObject result;
                try {
                    String auth = ex.getRequestHeaders().getFirst("Authorization");
                    if (auth == null || !MessageDigest.isEqual(auth.getBytes(StandardCharsets.UTF_8), ("Bearer " + token).getBytes(StandardCharsets.UTF_8))) {
                        code = 401; throw new IllegalArgumentException("Unauthorized");
                    }
                    if (ex.getRequestHeaders().getFirst("Origin") != null) {code=403; throw new IllegalArgumentException("Browser origins are not supported");}
                    if (!ex.getRequestMethod().equals("POST") || !ex.getRequestURI().getPath().equals("/rpc")) {code=405; throw new IllegalArgumentException("POST /rpc required");}
                    byte[] body = ex.getRequestBody().readNBytes(65537);
                    if (body.length > 65536) {code=413; throw new IllegalArgumentException("Request too large");}
                    JsonObject request = JsonParser.parseString(new String(body, StandardCharsets.UTF_8)).getAsJsonObject();
                    idle.touch(System.nanoTime());
                    String operation=string(request,"op");
                    if (!Set.of("status","pulse","stop","quit").contains(operation) &&
                        (!request.has("bridgeProtocol") || request.get("bridgeProtocol").getAsInt()!=2)) {
                        code=409; throw new IllegalArgumentException("Incompatible Minecraft Dev Bridge protocol. Restart with the same plugin version.");
                    }
                    if(operation.equals("pulse"))result=pulse();
                    else {
                        if (JOBS.size() >= MAX_PENDING) {code=429; throw new IllegalStateException("Queue full");}
                        CompletableFuture<JsonObject> future = new CompletableFuture<>();
                        boolean read=operation.equals("status");
                        long timeout=read&&request.has("budgetMs")?integer(request,"budgetMs",1,15000):15000;
                        if(request.has("requestBudgetMs"))timeout=Math.min(timeout,integer(request,"requestBudgetMs",1,15000));
                        Job job = new Job(request, future, System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(timeout));
                        JOBS.add(job);
                        try { result = future.get(timeout+(read?30:1000), TimeUnit.MILLISECONDS); }
                        catch (TimeoutException e) {
                            future.cancel(false);JOBS.remove(job);code=504;
                            throw new IllegalStateException(read?"Status timeout":"Game thread/capture timeout; query status before retrying a mutation");
                        }
                    }
                } catch (Exception e) {
                    if(code==200) code=400;
                    Throwable cause = e instanceof ExecutionException ? e.getCause() : e;
                    result = obj("ok", false, "error", String.valueOf(cause.getMessage()));
                }
                byte[] bytes = JSON.toJson(result).getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
                ex.getResponseHeaders().set("Cache-Control", "no-store");
                ex.sendResponseHeaders(code, bytes.length);
                try (var output=ex.getResponseBody()) {output.write(bytes);}
                ex.close();
            });
            http.start();
            enabled = true;
            Runtime.getRuntime().addShutdownHook(new Thread(Bridge::close));
            System.out.println("[Minecraft Dev Bridge] loopback endpoint ready on " + port);
        } catch (Exception e) {throw new IllegalStateException("Cannot start Minecraft Dev Bridge", e);}
    }

    public static void close() {
        enabled=false;
        FrameCapture.close();
        if(server!=null)server.stop(0);
        if(workers!=null)workers.shutdownNow();
    }

    public static void tick() {
        if (!enabled) return;
        tick++;
        lastTickNs=System.nanoTime();
        identifyDevice();
        Minecraft mc = Minecraft.getInstance();
        if (connection != mc.getConnection()) {
            connection = mc.getConnection();
            turning=false;
            feedback.clear();
            events.reset();
            cursor++;
        }
        if (idle.expired(System.nanoTime(), !FrameCapture.activeStatus().isJsonNull())) {
            System.out.println("[Minecraft Dev Bridge] Idle timeout; stopping the dedicated test client");
            release(mc); enabled = false; mc.stop(); return;
        }
        mc.options.pauseOnLostFocus = false;
        if(mc.options.fullscreen().get())mc.options.fullscreen().set(false);
        while(!INVENTORY_RESULTS.isEmpty()){
            Screen shown=mc.gui.screen();
            INVENTORY_RESULTS.remove().complete(obj("ok",true,"tick",tick,"screen",shown==null?null:shown.getClass().getName()));
        }
        try {
            VirtualInput.tick(mc);
            Movement.tick(mc,tick);
        }
        catch (RuntimeException e) {
            // 模组抛出的重复键或松开回调异常不应让后续输入一直卡住。
            System.err.println("[Minecraft Dev Bridge] Input timer failed: " + e);
            release(mc);
        }
        for (int i=0; i<16; i++) {
            Job job=JOBS.poll(); if(job==null)break;
            if(expired(job))continue;
            try {
                String op = string(job.request, "op");
                if(op.equals("screenshot")) FrameCapture.start(job.request,job.result);
                else if(op.equals("tab_complete")) Observe.complete(mc,job.request,job.result,tick);
                else if(op.equals("motion") || op.equals("parkour"))
                    { if(turning)throw new IllegalStateException("Wait for the current turn to finish");
                      Movement.start(mc,tick,op,job.request,job.result,job.deadline); }
                else {
                    JsonObject result=execute(mc,op,job.request);
                    if(op.equals("inventory"))INVENTORY_RESULTS.add(job.result);
                    else job.result.complete(result);
                }
            } catch (Throwable e) {job.result.completeExceptionally(e);}
        }
    }

    public static void frame() {
        if(!enabled) return;
        frame++;
        lastFrameNs=System.nanoTime();
        FrameCapture.frame(frame,tick);
    }

    /** Mouse movement for the vanilla turn code this frame, or null when no turn is running. */
    public static double[] mouseCounts() {
        if(!turning) return null;
        Minecraft mc=Minecraft.getInstance();
        if(mc.player==null || mc.gui.screen()!=null) {turning=false;return null;}
        double t=Math.min(1,(System.nanoTime()-turnStart)/(double)turnNanos), k=turnLinear?t:t*t*(3-2*t);
        double yaw=turnYaw*k-turnedYaw, pitch=turnPitch*k-turnedPitch;
        turnedYaw+=yaw;turnedPitch+=pitch;
        if(t>=1)turning=false;
        // Inverse of MouseHandler.turnPlayer and Entity.turn, so the requested degrees survive sensitivity, spyglass and invert options.
        double s=mc.options.sensitivity().get()*0.6F+0.2F, degreesPerCount=s*s*s*0.15F;
        if(!(mc.options.getCameraType().isFirstPerson()&&mc.player.isScoping()))degreesPerCount*=8;
        return new double[]{yaw/degreesPerCount*(mc.options.invertMouseX().get()?-1:1),pitch/degreesPerCount*(mc.options.invertMouseY().get()?-1:1)};
    }

    static String json(Object value) {return JSON.toJson(value);}
    static JsonElement tree(Object value) {return JSON.toJsonTree(value);}

    private static boolean expired(Job job) {
        if(job.result.isDone()) return true;
        if(System.nanoTime()>job.deadline) {job.result.completeExceptionally(new TimeoutException("Queued action expired without execution")); return true;}
        return false;
    }

    private static JsonObject execute(Minecraft mc, String op, JsonObject r) throws Exception {
        if (r.has("expectedPid") && r.get("expectedPid").getAsLong() != ProcessHandle.current().pid())
            throw new IllegalStateException("Test client process changed; inspect status again");
        if(op.equals("status")) return status(mc,r);
        if(op.equals("events"))return events.read(r);
        if(op.equals("terrain")) return Terrain.scan(mc,r);
        if(op.equals("feedback")) {
            if (!session.equals(string(r,"session"))) throw new IllegalStateException("Client restarted during feedback");
            long from=r.get("cursor").getAsLong(), first=cursor-feedback.size();
            return obj("ok",true,"cursor",cursor,"lost",from<first||from>cursor,
                "messages",feedback.stream().skip(Math.max(0,from-first)).toList());
        }
        if(Movement.active() && !Set.of("capture_status","capture_stop","stop","quit").contains(op))
            throw new IllegalStateException("Movement active; stop before changing input");
        if(r.has("screen")&&!(mc.gui.screen()==null?"":mc.gui.screen().getClass().getName()).equals(string(r,"screen")))
            throw new IllegalStateException("Screen changed; inspect status first");
        if(op.equals("chat_click"))return events.clickText(mc,r,tick);
        if(op.equals("type"))return VirtualInput.type(mc,r,tick);
        if(op.equals("options"))return ClientOptions.apply(mc,r,tick);
        if(op.equals("disconnect")) {
            if(mc.level==null)return obj("ok",true,"tick",tick,"connected",false,"wasConnected",false);
            release(mc);
            // The pause menu's Disconnect button: leaves the server and shows the server list.
            mc.disconnectFromWorld(Component.translatable("multiplayer.status.quitting"));
            return obj("ok",true,"tick",tick,"connected",false,"wasConnected",true);
        }
        if(op.equals("connect")) {
            if(mc.level!=null||mc.player!=null)throw new IllegalStateException("Already connected; disconnect first");
            if(mc.gui.screen() instanceof ConnectScreen)throw new IllegalStateException("A connection attempt is already running; poll status");
            String address=string(r,"address");
            ServerAddress parsed=ServerAddress.parseString(address);
            if(!Set.of("127.0.0.1","localhost","::1").contains(parsed.getHost()))throw new IllegalArgumentException("The test client only connects to the local test server");
            // Same steps as the launch's quick play, so the server entry (and its resource-pack choice) is the one already in use.
            ServerList servers=new ServerList(mc);servers.load();
            ServerData server=servers.get(address);
            if(server==null) {server=new ServerData(I18n.get("selectServer.defaultName"),address,ServerData.Type.OTHER);servers.add(server,true);}
            if(r.has("resourcePacks"))server.setResourcePackStatus(ServerData.ServerPackStatus.valueOf(string(r,"resourcePacks").toUpperCase(Locale.ROOT)));
            servers.save();
            ConnectScreen.startConnecting(new JoinMultiplayerScreen(new TitleScreen()),mc,parsed,server,true,null);
            return obj("ok",true,"tick",tick,"connecting",true,"address",address);
        }
        if (op.equals("key") || op.equals("input") || op.equals("mouse") || op.equals("text")) {
            JsonObject result = VirtualInput.execute(mc,op,r);
            result.addProperty("tick",tick);
            return result;
        }
        if(op.equals("capture_start"))return FrameCapture.start(r,null);
        if(op.equals("capture_status"))return FrameCapture.status(string(r,"id"));
        if(op.equals("capture_stop"))return FrameCapture.stop(string(r,"id"));
        if(op.equals("stop")) {release(mc);return obj("ok",true,"tick",tick);}
        if(op.equals("quit")) {
            release(mc);mc.stop();return obj("ok",true);
        }
        if(op.equals("ui_click")) {
            Screen screen=mc.gui.screen();
            if(screen==null || !screen.getClass().getName().equals(string(r,"screen"))) throw new IllegalStateException("Screen changed; inspect status first");
            int i=integer(r,"index",0,screen.children().size()-1);
            if(!(screen.children().get(i) instanceof AbstractWidget w) || !w.active || !((local.mcbridge.mixin.WidgetAccess)w).bridgeVisible())throw new IllegalArgumentException("Not an active widget");
            double x=w.getX()+w.getWidth()/2.0, y=w.getY()+w.getHeight()/2.0;
            if (screen.getChildAt(x,y).orElse(null)!=w)
                throw new IllegalStateException("Widget is obscured or out of view; inspect the screen first");
            VirtualInput.execute(mc,"mouse",obj("action","click","button",1,"x",x,"y",y,"screen",string(r,"screen")));
            return obj("ok",true,"clicked",true);
        }
        if(op.equals("close_screen")) {
            Screen before=mc.gui.screen();
            if(before!=null) {
                release(mc);
                VirtualInput.escape(mc);
                if(mc.gui.screen()==before)throw new IllegalStateException("Esc did not close this screen; use its controls");
            }
            return obj("ok",true,"tick",tick,"closed",before!=null,"screen",mc.gui.screen()==null?null:mc.gui.screen().getClass().getName());
        }
        if(op.equals("reload_resources")) {mc.reloadResourcePacks();return obj("ok",true,"scheduled",true);}
        if(mc.player==null || mc.gameMode==null)throw new IllegalStateException("Client is not in a world");
        var p=mc.player;
        switch(op) {
            case "chat" -> {
                String message=string(r,"message");
                if(message.isBlank()||message.length()>256||message.stripLeading().startsWith("/")||
                   message.indexOf('§')>=0||message.codePoints().anyMatch(Character::isISOControl))
                    throw new IllegalArgumentException("Invalid chat message");
                p.connection.sendChat(message.strip());
            }
            case "command" -> {
                String cmd=string(r,"command");
                if(cmd.isBlank()||cmd.length()>2048||cmd.contains("\n")||cmd.contains("\r"))throw new IllegalArgumentException("Invalid command");
                long before=cursor;
                p.connection.sendCommand(cmd);
                return obj("ok",true,"tick",tick,"cursor",before,"session",session);
            }
            case "look" -> {turning=false;p.setYRot((float)number(r,"yaw",-36000,36000));p.setXRot((float)number(r,"pitch",-90,90));}
            case "turn" -> {
                if(mc.gui.screen()!=null)throw new IllegalStateException("Close the current screen before turning");
                boolean relative=r.has("relative")&&r.get("relative").getAsBoolean();
                double yaw=number(r,"yaw",-36000,36000), pitch=number(r,"pitch",relative?-180:-90,relative?180:90);
                int duration=integer(r,"durationMs",1,10000);
                String easing=r.has("easing")?string(r,"easing"):"smooth";
                if(!Set.of("smooth","linear").contains(easing))throw new IllegalArgumentException("Unknown easing: "+easing);
                // An absolute target turns the shorter way round; pitch stops at the vanilla limits.
                turnYaw=relative?yaw:Mth.wrapDegrees(yaw-p.getYRot());
                turnPitch=Math.clamp(relative?p.getXRot()+pitch:pitch,-90.0,90.0)-p.getXRot();
                turnedYaw=turnedPitch=0;turnLinear=easing.equals("linear");
                turnNanos=TimeUnit.MILLISECONDS.toNanos(duration);turnStart=System.nanoTime();turning=true;
                return obj("ok",true,"tick",tick,"deltaYaw",turnYaw,"deltaPitch",turnPitch);
            }
            case "camera" -> {mc.options.setCameraType(CameraType.valueOf(string(r,"mode")));}
            case "hotbar" -> p.getInventory().setSelectedSlot(integer(r,"slot",0,8));
            case "attack" -> ((ActionAccess)mc).bridgeAttack();
            case "use" -> ((ActionAccess)mc).bridgeUse();
            case "inventory" -> {
                if(mc.gui.screen()!=null||mc.gui.overlay()!=null)throw new IllegalStateException("Close the current screen first");
                release(mc);
                VirtualInput.action(mc,op);
            }
            case "force_close_screen" -> {release(mc);p.closeContainer();mc.gui.setScreen(null);}
            case "drop", "drop_stack", "swap_hands", "pick" -> {
                if(mc.gui.screen()!=null)throw new IllegalStateException("Close the current screen first");
                VirtualInput.action(mc,op);
            }
            case "click_slot" -> {
                int id=container(mc,r);
                String mode=string(r,"mode");
                if(!Set.of("PICKUP","QUICK_MOVE","SWAP","CLONE","THROW","PICKUP_ALL").contains(mode))throw new IllegalArgumentException("Unsupported slot mode: "+mode+" (drags use mc_drag_slots)");
                // Slot -999 is a click outside the window, which drops the carried stack.
                boolean outside=r.get("slot").getAsDouble()==AbstractContainerMenu.SLOT_CLICKED_OUTSIDE;
                if(outside&&!mode.equals("PICKUP"))throw new IllegalArgumentException("Slot -999 (outside the window) is only valid with mode PICKUP");
                int slot=outside?AbstractContainerMenu.SLOT_CLICKED_OUTSIDE:integer(r,"slot",0,p.containerMenu.slots.size()-1);
                int button=r.has("button")?integer(r,"button",0,40):0;
                boolean valid=switch(mode) {
                    case "SWAP" -> button<=8||button==40;
                    case "CLONE" -> button==2;
                    case "PICKUP_ALL" -> button==0;
                    default -> button<=1;
                };
                if(!valid)throw new IllegalArgumentException("Invalid button "+button+" for "+mode+": PICKUP/QUICK_MOVE/THROW take 0 or 1, SWAP takes hotbar 0-8 or 40 for the off hand, CLONE takes 2, PICKUP_ALL takes 0");
                mc.gameMode.handleContainerInput(id,slot,button,ContainerInput.valueOf(mode),p);
                return obj("ok",true,"tick",tick,"carried",item(p.containerMenu.getCarried()));
            }
            case "drag_slots" -> {
                int id=container(mc,r);
                int type=integer(r,"button",0,2);
                if(p.containerMenu.getCarried().isEmpty())throw new IllegalStateException("Nothing is carried on the cursor; pick up a stack with mc_click_slot first");
                if(!AbstractContainerMenu.isValidQuickcraftType(type,p))throw new IllegalArgumentException("Middle-button drags need creative mode");
                JsonArray list=r.getAsJsonArray("slots");
                if(list.size()<1||list.size()>64)throw new IllegalArgumentException("Give 1-64 slots");
                Set<Integer> slots=new LinkedHashSet<>();
                for(JsonElement e:list) {
                    double v=e.getAsDouble();
                    if(v!=Math.rint(v)||v<0||v>=p.containerMenu.slots.size()||!slots.add((int)v))throw new IllegalArgumentException("Invalid or repeated slot: "+e);
                }
                mc.gameMode.handleContainerInput(id,AbstractContainerMenu.SLOT_CLICKED_OUTSIDE,AbstractContainerMenu.getQuickcraftMask(AbstractContainerMenu.QUICKCRAFT_HEADER_START,type),ContainerInput.QUICK_CRAFT,p);
                for(int slot:slots)mc.gameMode.handleContainerInput(id,slot,AbstractContainerMenu.getQuickcraftMask(AbstractContainerMenu.QUICKCRAFT_HEADER_CONTINUE,type),ContainerInput.QUICK_CRAFT,p);
                mc.gameMode.handleContainerInput(id,AbstractContainerMenu.SLOT_CLICKED_OUTSIDE,AbstractContainerMenu.getQuickcraftMask(AbstractContainerMenu.QUICKCRAFT_HEADER_END,type),ContainerInput.QUICK_CRAFT,p);
                return obj("ok",true,"tick",tick,"carried",item(p.containerMenu.getCarried()));
            }
            case "container_button" -> {
                int id=container(mc,r);
                int button=integer(r,"button",0,255);
                // Same order as the vanilla enchanting, stonecutter and loom screens: predict locally, then tell the server.
                if(!p.containerMenu.clickMenuButton(p,button))throw new IllegalStateException("The open menu rejected button "+button+" (not available right now)");
                mc.gameMode.handleInventoryButtonClick(id,button);
            }
            default -> throw new IllegalArgumentException("Unknown operation: "+op);
        }
        return obj("ok",true,"tick",tick);
    }

    private static int container(Minecraft mc,JsonObject r) {
        int id=integer(r,"containerId",0,Integer.MAX_VALUE);
        if(mc.player.containerMenu.containerId!=id)throw new IllegalStateException("Container changed; inspect status first");
        // The creative inventory is a client-only menu whose slot numbers mean something else to the server.
        if(mc.gui.screen() instanceof CreativeModeInventoryScreen)throw new IllegalStateException("Slot actions are not supported in the creative inventory; switch the test player to survival or use server commands");
        return id;
    }
    static JsonObject item(ItemStack item) {
        return obj("item",BuiltInRegistries.ITEM.getKey(item.getItem()).toString(),"count",item.getCount(),"name",item.getHoverName().getString());
    }

    private static void widgets(GuiEventListener listener,Integer index,JsonArray out,int depth) {
        if(out.size()>=200)return;
        if(listener instanceof AbstractWidget w) {
            JsonObject o=obj("index",index,"type",w.getClass().getSimpleName(),"text",w.getMessage().getString(),"focused",w.isFocused(),"active",w.active,"visible",((local.mcbridge.mixin.WidgetAccess)w).bridgeVisible(),"x",w.getX(),"y",w.getY(),"width",w.getWidth(),"height",w.getHeight());
            if(w instanceof EditBox box) {o.addProperty("value",box.getValue());o.addProperty("focused",box.isFocused());}
            out.add(o);
        }
        if(depth<6&&listener instanceof ContainerEventHandler c)for(GuiEventListener child:c.children())widgets(child,null,out,depth+1);
    }

    private static JsonObject status(Minecraft mc, JsonObject request) {
        boolean includeBindings=request.has("bindings")&&request.get("bindings").getAsBoolean();
        boolean compact=request.has("compact")&&request.get("compact").getAsBoolean();
        Set<String> fields=new HashSet<>();
        if(request.has("fields"))for(var field:request.getAsJsonArray("fields"))fields.add(field.getAsString());
        boolean all=fields.isEmpty();
        Set<String> include=new HashSet<>();
        if(request.has("include"))for(JsonElement e:request.getAsJsonArray("include"))include.add(e.getAsString());
        boolean tooltips=include.contains("tooltips");
        long flags=SDLVideo.SDL_GetWindowFlags(mc.getWindow().handle());
        JsonObject s=obj("ok",true,"version",FabricLoader.getInstance().getModContainer("minecraft").orElseThrow().getMetadata().getVersion().getFriendlyString(),"tick",tick,"frame",frame,"fps",mc.getFps(),"dedicated",true,"focused",(flags&SDLVideo.SDL_WINDOW_INPUT_FOCUS)!=0,"hidden",(flags&SDLVideo.SDL_WINDOW_HIDDEN)!=0,"mouseGrabbed",(flags&SDLVideo.SDL_WINDOW_MOUSE_GRABBED)!=0 || SDLMouse.SDL_GetWindowRelativeMouseMode(mc.getWindow().handle()),"connected",mc.player!=null,"inputRemainingMs",VirtualInput.remainingMs(),"timestamp",Instant.now().toString());
        var window = mc.getWindow();
        if(all||fields.contains("input"))s.add("input",VirtualInput.status(mc));
        if(all||fields.contains("movement"))s.add("movement",Movement.status());
        if(all||fields.contains("graphics"))s.add("graphics",graphics);
        if(all||fields.contains("latestEvent"))s.addProperty("latestEvent",events.latest());
        if (includeBindings) s.add("bindings",VirtualInput.bindings(mc));
        s.add("gui",obj("width",window.getGuiScaledWidth(),"height",window.getGuiScaledHeight(),
            "scale",window.getGuiScale(),"mouseX",mc.mouseHandler.getScaledXPos(window),"mouseY",mc.mouseHandler.getScaledYPos(window),
            "x",mc.mouseHandler.getScaledXPos(window),"y",mc.mouseHandler.getScaledYPos(window),
            "overlay",mc.gui.overlay()!=null));
        s.addProperty("idleRemainingSeconds",idle.remainingSeconds(System.nanoTime()));
        s.addProperty("loading",mc.gui.overlay()!=null);
        s.addProperty("keysRemainingMs",VirtualInput.remainingMs());
        s.addProperty("turnRemainingMs",turning?Math.max(1,(turnStart+turnNanos-System.nanoTime())/1000000):0);
        s.addProperty("pid",ProcessHandle.current().pid());
        s.addProperty("bridgeProtocol",2);
        Screen screen=mc.gui.screen();
        s.addProperty("screen",screen==null?null:screen.getClass().getName());
        JsonArray widgets=new JsonArray();
        if(screen!=null && (all||fields.contains("widgets")||fields.contains("screenTitle")||fields.contains("editBox"))) {
            if (screen.getFocused() instanceof EditBox box)
                s.add("editBox",obj("text",box.getValue(),"cursor",box.getCursorPosition(),"selection",box.getHighlighted()));
            s.addProperty("screenTitle",screen.getTitle().getString());
            for(int i=0;i<screen.children().size();i++)widgets(screen.children().get(i),i,widgets,0);
        }
        s.add("widgets",widgets);
        if(mc.player!=null) {
            var p=mc.player;
            s.add("player",obj("name",p.getName().getString(),"x",p.getX(),"y",p.getY(),"z",p.getZ(),"yaw",p.getYRot(),"pitch",p.getXRot(),"health",p.getHealth(),"onGround",p.onGround(),"usingItem",p.isUsingItem(),"sprinting",p.isSprinting(),"sneaking",p.isShiftKeyDown(),"hotbar",p.getInventory().getSelectedSlot(),"camera",mc.options.getCameraType().name()));
            if(all||fields.contains("player"))Observe.player(mc,s.getAsJsonObject("player"));
            if(all||fields.contains("hud"))s.add("hud",Observe.hud(mc));
            if((fields.contains("scoreboard")||include.contains("scoreboard"))&&mc.level!=null)s.add("scoreboard",Observe.scoreboard(mc));
            if((fields.contains("tabList")||include.contains("tablist")))s.add("tabList",Observe.tabList(mc));
            if((fields.contains("entities")||include.contains("entities"))&&mc.level!=null)s.add("entities",Observe.entities(mc));
            if(fields.contains("tooltip"))s.add("tooltip",Observe.tooltip(mc,p.getMainHandItem()));
            s.getAsJsonObject("player").addProperty("destroying",mc.gameMode!=null && mc.gameMode.isDestroying());
            var velocity=p.getDeltaMovement();
            var player=s.getAsJsonObject("player");
            player.addProperty("vx",velocity.x);player.addProperty("vy",velocity.y);player.addProperty("vz",velocity.z);
            player.addProperty("horizontalCollision",p.horizontalCollision);
            player.addProperty("verticalCollision",p.verticalCollision);
            player.addProperty("inWater",p.isInWater());
            player.addProperty("climbing",p.onClimbable());
            player.addProperty("food",p.getFoodData().getFoodLevel());
            s.addProperty("containerId",p.containerMenu.containerId);
            // 读取渲染器当前选择的目标，避免移动或方块更新后立即误点。
            var target = obj("type",mc.hitResult==null ? "miss" : mc.hitResult.getType().name().toLowerCase(Locale.ROOT));
            if (mc.hitResult instanceof BlockHitResult block && block.getType()==HitResult.Type.BLOCK && mc.level!=null) {
                var pos=block.getBlockPos();
                target.addProperty("x",pos.getX());
                target.addProperty("y",pos.getY());
                target.addProperty("z",pos.getZ());
                target.addProperty("face",block.getDirection().name().toLowerCase(Locale.ROOT));
                target.addProperty("block",BuiltInRegistries.BLOCK.getKey(mc.level.getBlockState(pos).getBlock()).toString());
            } else if (mc.hitResult instanceof EntityHitResult entity) {
                target=Observe.entity(mc,entity.getEntity());
            }
            target.addProperty("kind",target.get("type").getAsString().toLowerCase(Locale.ROOT));
            s.add("target",target);
            if(all||fields.contains("slots")) {
                JsonArray slots=new JsonArray();
                for(int i=0;i<p.containerMenu.slots.size();i++) {
                    var item=p.containerMenu.slots.get(i).getItem();
                    if(compact&&item.isEmpty())slots.add(new JsonObject());
                    else slots.add(obj("slot",i,"item",BuiltInRegistries.ITEM.getKey(item.getItem()).toString(),"count",item.getCount(),"name",item.getHoverName().getString()));
                    if(tooltips&&!item.isEmpty())slots.get(i).getAsJsonObject().add("tooltip",Observe.tooltip(mc,item));
                }
                if (screen instanceof AbstractContainerScreen<?> container && container.getMenu()==p.containerMenu)
                    InputCompat.positions(container,slots);
                if(compact)for(int i=slots.size()-1;i>=0;i--)if(!slots.get(i).getAsJsonObject().has("slot"))slots.remove(i);
                s.add("slots",slots);
            }
            var carried = p.containerMenu.getCarried();
            s.add("carried",item(carried));
            if(tooltips&&!carried.isEmpty())s.getAsJsonObject("carried").add("tooltip",Observe.tooltip(mc,carried));
        }
        if(all||fields.contains("resourcePacks"))s.add("resourcePacks",JSON.toJsonTree(mc.getResourcePackRepository().getSelectedIds()));
        if(all||fields.contains("capture"))s.add("capture",FrameCapture.activeStatus());
        s.add("render",obj("width",mc.gameRenderer.mainRenderTarget().width,"height",mc.gameRenderer.mainRenderTarget().height,"fpsLimit",mc.options.framerateLimit().get()));
        if(!all)s.keySet().removeIf(k->!k.equals("ok")&&!fields.contains(k));
        return s;
    }

    private static void release(Minecraft mc) {
        turning=false;
        Movement.cancel(mc,"CANCELLED","Movement stopped");
        releaseKeys(mc);
    }

    static void releaseKeys(Minecraft mc) {
        VirtualInput.stop(mc);
        KeyMapping.releaseAll();
        KeyMapping.resetToggleKeys();
        if(mc.player!=null && mc.gameMode!=null) {
            if(mc.player.isUsingItem())mc.gameMode.releaseUsingItem(mc.player);
            mc.gameMode.stopDestroyBlock();
            mc.player.setSprinting(false);
        }
    }
    static String string(JsonObject r,String key) {return r.get(key).getAsString();}
    static double number(JsonObject r,String key,double min,double max) {
        double v=r.get(key).getAsDouble();
        if(!Double.isFinite(v)||v<min||v>max)throw new IllegalArgumentException("Out of range: "+key);
        return v;
    }
    static int integer(JsonObject r,String key,int min,int max) {
        double v=number(r,key,min,max);if(v!=Math.rint(v))throw new IllegalArgumentException("Integer required: "+key);return (int)v;
    }
    static JsonObject obj(Object...pairs) {
        JsonObject o=new JsonObject();for(int i=0;i<pairs.length;i+=2)o.add(pairs[i].toString(),JSON.toJsonTree(pairs[i+1]));return o;
    }
}
