package local.mcbridge;

import com.google.gson.*;
import com.sun.net.httpserver.HttpServer;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.*;
import net.minecraft.client.gui.components.AbstractWidget;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.components.events.ContainerEventHandler;
import net.minecraft.client.gui.components.events.GuiEventListener;
import net.minecraft.client.gui.screens.ConnectScreen;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.screens.TitleScreen;
import net.minecraft.client.gui.screens.multiplayer.JoinMultiplayerScreen;
import net.minecraft.client.multiplayer.ServerData;
import net.minecraft.client.multiplayer.ServerList;
import net.minecraft.client.multiplayer.resolver.ServerAddress;
import net.minecraft.client.resources.language.I18n;
import net.minecraft.network.chat.Component;
import net.minecraft.client.gui.screens.inventory.AbstractContainerScreen;
import net.minecraft.client.gui.screens.inventory.CreativeModeInventoryScreen;
import net.minecraft.client.input.MouseButtonEvent;
import net.minecraft.client.input.MouseButtonInfo;
import net.minecraft.client.player.ClientInput;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.util.Mth;
import net.minecraft.util.StringUtil;
import net.minecraft.world.entity.player.Input;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ContainerInput;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.phys.Vec2;
import org.lwjgl.sdl.SDLVideo;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Supplier;

/** All game state is accessed on the game thread; the HTTP worker only queues jobs. */
public class Bridge implements ClientModInitializer {
    private static final Gson JSON = new GsonBuilder().serializeNulls().create();
    private static final Queue<Job> JOBS = new ConcurrentLinkedQueue<>();
    private static final int MAX_PENDING = 64;
    private static boolean enabled;
    private static HttpServer server;
    private static ExecutorService workers;
    private static Path gameDir;
    private static long tick, frame, inputUntil;
    private static boolean forward, back, left, right, jump, sneak, sprint, use, attack;
    private static boolean turning, turnLinear;
    private static long turnStart, turnNanos;
    private static double turnYaw, turnPitch, turnedYaw, turnedPitch;
    /** Tick at which a held use/attack starts; one tick late when sneak changes so the server learns the sneak state first. */
    private static long startTick;
    private static boolean startUse, startAttack;
    private static Screen lastScreen;
    private static boolean inWorld;
    private static Job current;
    private static final RemoteInput INPUT = new RemoteInput();
    private record Job(JsonObject request, CompletableFuture<JsonObject> result, long deadline) {}
    /** Reply for an action that vanilla's own key handling performs later in the tick it was requested in. */
    private record Deferred(CompletableFuture<JsonObject> result, Supplier<JsonObject> value) {}
    private static final List<Deferred> DEFERRED = new ArrayList<>();

    @Override public void onInitializeClient() {
        // Installing this jar in a normal profile never enables automation implicitly.
        if (!Boolean.getBoolean("mcbridge.dedicated")) return;
        try {
            gameDir = FabricLoader.getInstance().getGameDir().toAbsolutePath();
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
                    if (JOBS.size() >= MAX_PENDING) {code=429; throw new IllegalStateException("Queue full");}
                    JsonObject request = JsonParser.parseString(new String(body, StandardCharsets.UTF_8)).getAsJsonObject();
                    CompletableFuture<JsonObject> future = new CompletableFuture<>();
                    Job job = new Job(request, future, System.nanoTime()+TimeUnit.SECONDS.toNanos(15));
                    JOBS.add(job);
                    try { result = future.get(16, TimeUnit.SECONDS); }
                    catch (TimeoutException e) {future.cancel(false); code=504; throw new IllegalStateException("Game thread/capture timeout; query status before retrying a mutation");}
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
        Minecraft mc = Minecraft.getInstance();
        mc.options.pauseOnLostFocus = false;
        // Clicking through the video settings must not leave a fullscreen request behind for the next launch.
        if(mc.options.fullscreen().get())mc.options.fullscreen().set(false);
        for(Deferred d:DEFERRED)try {d.result.complete(d.value.get());}catch(Throwable e) {d.result.completeExceptionally(e);}
        DEFERRED.clear();
        Screen screen=mc.gui.screen();
        if(screen!=lastScreen) {lastScreen=screen;Keys.screenChanged(mc);}
        // Keys held for the world must not leak into the menus shown after a disconnect.
        if(inWorld&&mc.player==null)Keys.releaseAll(mc);
        inWorld=mc.player!=null;
        Keys.tick(mc,tick);
        if (System.nanoTime() >= inputUntil || mc.player == null || screen!=null) release(mc);
        for (int i=0; i<16; i++) {
            Job job=JOBS.poll(); if(job==null)break;
            if(expired(job))continue;
            try {
                String op = string(job.request, "op");
                current=job;
                if(op.equals("screenshot")) FrameCapture.start(job.request,job.result);
                else {JsonObject result=execute(mc, op, job.request);if(result!=null)job.result.complete(result);}
            } catch (Throwable e) {job.result.completeExceptionally(e);}
        }
        current=null;
        if(mc.player!=null) {
            mc.player.input=INPUT;
            // Held use and attack are real key states: vanilla's key handling repeats use and keeps mining from them.
            // A key that is down acts in the same tick, so a delayed start keeps it up until then.
            mc.options.keyUse.setDown(use&&tick>=startTick);
            mc.options.keyAttack.setDown(attack&&tick>=startTick);
            if((startUse||startAttack)&&tick>=startTick) {
                if(startUse)Keys.click(mc.options.keyUse);
                if(startAttack)Keys.click(mc.options.keyAttack);
                startUse=startAttack=false;
            }
        }
    }

    public static boolean enabled() {return enabled;}
    public static long currentTick() {return tick;}
    public static boolean attackHeld() {return enabled&&attack;}
    public static boolean keyDown(int scancode) {return enabled&&Keys.isDown(scancode);}

    /** Answers after the current tick has run, so the caller never observes the state from before its own action. */
    private static JsonObject defer(Supplier<JsonObject> value) {DEFERRED.add(new Deferred(current.result,value));return null;}
    private static JsonObject deferred(Minecraft mc) {
        return defer(()->{Screen s=mc.gui.screen();return obj("ok",true,"tick",tick,"screen",s==null?null:s.getClass().getName());});
    }
    private static void requireWorld(Minecraft mc) {
        if(mc.gui.screen()!=null||mc.gui.overlay()!=null)throw new IllegalStateException("Close the current screen first; a player cannot do this while a screen is open");
    }

    public static void frame() {
        if(!enabled) return;
        frame++;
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

    private static boolean expired(Job job) {
        if(job.result.isDone()) return true;
        if(System.nanoTime()>job.deadline) {job.result.completeExceptionally(new TimeoutException("Queued action expired without execution")); return true;}
        return false;
    }

    private static JsonObject execute(Minecraft mc, String op, JsonObject r) throws Exception {
        if(op.equals("status")) return status(mc,r);
        if(op.equals("events"))return Observe.events(r);
        if(op.equals("chat_click"))return Observe.clickText(mc,r,tick);
        if(op.equals("tab_complete")) {Observe.complete(mc,r,current.result,tick);return null;}
        if(op.equals("options"))return ClientOptions.apply(mc,r,tick);
        if(op.equals("disconnect")) {
            if(mc.level==null)return obj("ok",true,"tick",tick,"connected",false,"wasConnected",false);
            turning=false;release(mc);Keys.releaseAll(mc);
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
        if(op.equals("capture_start"))return FrameCapture.start(r,null);
        if(op.equals("capture_status"))return FrameCapture.status(string(r,"id"));
        if(op.equals("capture_stop"))return FrameCapture.stop(string(r,"id"));
        if(op.equals("stop")) {turning=false;release(mc);Keys.releaseAll(mc);return obj("ok",true,"tick",tick);}
        if(op.equals("quit")) {turning=false;release(mc);Keys.releaseAll(mc);mc.stop();return obj("ok",true);}
        if(op.equals("key"))return Keys.key(mc,r,tick);
        if(op.equals("type"))return Keys.type(mc,r,tick);
        if(op.equals("mouse"))return Keys.mouse(mc,r,tick);
        if(op.equals("close_screen")) {
            Screen before=mc.gui.screen();
            if(before==null)return obj("ok",true,"tick",tick,"closed",false,"screen",null);
            release(mc);
            Keys.escape(mc);
            Screen after=mc.gui.screen();
            if(after==before)throw new IllegalStateException("Esc does not close "+before.getClass().getName()+"; a player has to use one of its controls (force_close_screen discards it without the screen's own close handling)");
            return obj("ok",true,"tick",tick,"closed",true,"screen",after==null?null:after.getClass().getName());
        }
        if(op.equals("ui_click")) {
            Screen screen=mc.gui.screen();
            if(screen==null || !screen.getClass().getName().equals(string(r,"screen"))) throw new IllegalStateException("Screen changed; inspect status first");
            int i=integer(r,"index",0,screen.children().size()-1);
            if(!(screen.children().get(i) instanceof AbstractWidget w) || !w.active || !Compat.visible(w))throw new IllegalArgumentException("Not an active widget");
            MouseButtonEvent ev=new MouseButtonEvent(w.getX()+w.getWidth()/2.0,w.getY()+w.getHeight()/2.0,new MouseButtonInfo(1,0));
            boolean clicked=w.mouseClicked(ev,false);w.mouseReleased(ev);
            if(!clicked)throw new IllegalStateException("Widget did not accept click");
            return obj("ok",true,"clicked",true);
        }
        if(op.equals("reload_resources")) {mc.reloadResourcePacks();return obj("ok",true,"scheduled",true);}
        if(mc.player==null || mc.gameMode==null)throw new IllegalStateException("Client is not in a world");
        var p=mc.player;
        switch(op) {
            case "command" -> {
                String cmd=string(r,"command");
                if(cmd.startsWith("/"))cmd=cmd.substring(1);
                // The server disconnects players for disallowed characters (section sign, control characters), so refuse them here.
                if(cmd.isBlank()||cmd.length()>2048||!cmd.codePoints().allMatch(StringUtil::isAllowedChatCharacter))throw new IllegalArgumentException("Invalid command");
                p.connection.sendCommand(cmd);
            }
            case "chat" -> {
                String message=string(r,"message").strip();
                if(message.isEmpty()||message.length()>256)throw new IllegalArgumentException("Chat message must be 1-256 characters");
                if(message.startsWith("/"))throw new IllegalArgumentException("Chat message starts with '/'; use mc_client_command for commands");
                // The server kicks players for disallowed characters (section sign, control characters), so refuse them here.
                if(!message.codePoints().allMatch(StringUtil::isAllowedChatCharacter))throw new IllegalArgumentException("Chat message contains disallowed characters");
                p.connection.sendChat(message);
                return obj("ok",true,"tick",tick,"message",message);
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
            case "input" -> {
                if(mc.gui.screen()!=null)throw new IllegalStateException("Close the current screen before moving");
                int duration=integer(r,"durationMs",1,10000);
                Set<String> keys=new HashSet<>();
                for(JsonElement e:r.getAsJsonArray("keys")) {
                    String k=e.getAsString();
                    if(!Set.of("forward","back","left","right","jump","sneak","sprint","use","attack").contains(k))throw new IllegalArgumentException("Unknown input: "+k);
                    keys.add(k);
                }
                boolean sneakChanges=keys.contains("sneak")!=sneak;
                release(mc);
                forward=keys.contains("forward");back=keys.contains("back");left=keys.contains("left");right=keys.contains("right");
                jump=keys.contains("jump");sneak=keys.contains("sneak");sprint=keys.contains("sprint");use=keys.contains("use");attack=keys.contains("attack");
                inputUntil=System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(duration);
                startUse=use;startAttack=attack;
                // The first click must not overtake the sneak state: vanilla sends it to the server at the end of this tick.
                startTick=sneakChanges&&(use||attack)?tick+1:tick;
                return deferred(mc);
            }
            case "attack" -> {requireWorld(mc);Keys.click(mc.options.keyAttack);return deferred(mc);}
            case "use" -> {requireWorld(mc);Keys.click(mc.options.keyUse);return deferred(mc);}
            case "drop","drop_stack" -> {
                requireWorld(mc);
                if(op.equals("drop_stack"))Keys.holdModifierForTick("ctrl",tick);
                Keys.click(mc.options.keyDrop);return deferred(mc);
            }
            case "swap_hands" -> {requireWorld(mc);Keys.click(mc.options.keySwapOffhand);return deferred(mc);}
            case "pick" -> {requireWorld(mc);Keys.click(mc.options.keyPickItem);return deferred(mc);}
            case "inventory" -> {requireWorld(mc);release(mc);Keys.click(mc.options.keyInventory);return deferred(mc);}
            case "force_close_screen" -> {release(mc);p.closeContainer();mc.gui.setScreen(null);}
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
            JsonObject o=obj("index",index,"type",w.getClass().getSimpleName(),"text",w.getMessage().getString(),"active",w.active,"visible",Compat.visible(w),"x",w.getX(),"y",w.getY(),"width",w.getWidth(),"height",w.getHeight());
            if(w instanceof EditBox box) {o.addProperty("value",box.getValue());o.addProperty("focused",box.isFocused());}
            out.add(o);
        }
        if(depth<6&&listener instanceof ContainerEventHandler c)for(GuiEventListener child:c.children())widgets(child,null,out,depth+1);
    }

    private static JsonObject status(Minecraft mc,JsonObject r) {
        Set<String> include=new HashSet<>();
        if(r.has("include"))for(JsonElement e:r.getAsJsonArray("include"))include.add(e.getAsString());
        long flags=SDLVideo.SDL_GetWindowFlags(mc.getWindow().handle());
        JsonObject s=obj("ok",true,"version",Compat.MINECRAFT,"tick",tick,"frame",frame,"fps",mc.getFps(),"dedicated",true,"focused",(flags&SDLVideo.SDL_WINDOW_INPUT_FOCUS)!=0,"hidden",(flags&SDLVideo.SDL_WINDOW_HIDDEN)!=0,"mouseGrabbed",mc.mouseHandler.isMouseGrabbed(),"connected",mc.player!=null,"loading",mc.gui.overlay()!=null,"inputRemainingMs",Math.max(0,(inputUntil-System.nanoTime())/1000000),"keysRemainingMs",Keys.heldRemainingMs(),"turnRemainingMs",turning?Math.max(1,(turnStart+turnNanos-System.nanoTime())/1000000):0,"timestamp",Instant.now().toString());
        Screen screen=mc.gui.screen();
        s.addProperty("screen",screen==null?null:screen.getClass().getName());
        JsonArray widgets=new JsonArray();
        if(screen!=null) {
            s.addProperty("screenTitle",screen.getTitle().getString());
            // Top-level widgets carry the index mc_ui_click takes; nested ones (index null) are reached with mc_mouse at their coordinates.
            for(int i=0;i<screen.children().size();i++)widgets(screen.children().get(i),i,widgets,0);
            var window=mc.getWindow();
            s.add("gui",obj("width",window.getGuiScaledWidth(),"height",window.getGuiScaledHeight(),"scale",window.getGuiScale(),"mouseX",mc.mouseHandler.getScaledXPos(window),"mouseY",mc.mouseHandler.getScaledYPos(window)));
        }
        s.add("widgets",widgets);
        if(mc.player!=null) {
            var p=mc.player;
            s.add("player",obj("name",p.getName().getString(),"x",p.getX(),"y",p.getY(),"z",p.getZ(),"yaw",p.getYRot(),"pitch",p.getXRot(),"health",p.getHealth(),"onGround",p.onGround(),"usingItem",p.isUsingItem(),"sprinting",p.isSprinting(),"sneaking",p.isShiftKeyDown(),"hotbar",p.getInventory().getSelectedSlot(),"camera",mc.options.getCameraType().name()));
            Observe.player(mc,s.getAsJsonObject("player"));
            s.add("target",Observe.target(mc));
            s.add("hud",Observe.hud(mc));
            if(include.contains("scoreboard"))s.add("scoreboard",Observe.scoreboard(mc));
            if(include.contains("tablist"))s.add("tabList",Observe.tabList(mc));
            if(include.contains("entities"))s.add("entities",Observe.entities(mc));
            s.addProperty("containerId",p.containerMenu.containerId);
            s.add("carried",item(p.containerMenu.getCarried()));
            boolean tooltips=include.contains("tooltips");
            if(tooltips&&!p.containerMenu.getCarried().isEmpty())s.getAsJsonObject("carried").add("tooltip",Observe.tooltip(mc,p.containerMenu.getCarried()));
            JsonArray slots=new JsonArray();
            for(int i=0;i<p.containerMenu.slots.size();i++) {
                var item=p.containerMenu.slots.get(i).getItem();
                JsonObject o=item(item);o.addProperty("slot",i);
                // Centre of the slot in GUI coordinates, for mc_mouse (hover tooltips, clicks with modifiers).
                if(screen instanceof AbstractContainerScreen<?> container) {
                    var slot=p.containerMenu.slots.get(i);
                    o.addProperty("x",((local.mcbridge.mixin.ContainerScreenAccess)container).bridgeLeft()+slot.x+8);
                    o.addProperty("y",((local.mcbridge.mixin.ContainerScreenAccess)container).bridgeTop()+slot.y+8);
                }
                if(tooltips&&!item.isEmpty())o.add("tooltip",Observe.tooltip(mc,item));
                slots.add(o);
            }
            s.add("slots",slots);
        }
        s.addProperty("latestEvent",Observe.latest());
        s.add("resourcePacks",JSON.toJsonTree(mc.getResourcePackRepository().getSelectedIds()));
        s.add("capture",FrameCapture.activeStatus());
        s.add("render",obj("width",mc.gameRenderer.mainRenderTarget().width,"height",mc.gameRenderer.mainRenderTarget().height,"fpsLimit",mc.options.framerateLimit().get()));
        return s;
    }

    private static void release(Minecraft mc) {
        forward=back=left=right=jump=sneak=sprint=use=attack=startUse=startAttack=false;
        inputUntil=0;
        mc.options.keyUse.setDown(false);
        mc.options.keyAttack.setDown(false);
        if(mc.player!=null && mc.gameMode!=null) {
            if(mc.player.isUsingItem())mc.gameMode.releaseUsingItem(mc.player);
            mc.gameMode.stopDestroyBlock();
            mc.player.setSprinting(false);
        }
    }
    private static class RemoteInput extends ClientInput {
        @Override public void tick() {
            keyPresses=new Input(forward,back,left,right,jump,sneak,sprint);
            float x=(left?1:0)-(right?1:0), z=(forward?1:0)-(back?1:0);
            moveVector=new Vec2(x,z).normalized();
        }
    }
    private static String string(JsonObject r,String key) {return r.get(key).getAsString();}
    static double number(JsonObject r,String key,double min,double max) {
        double v=r.get(key).getAsDouble();
        if(!Double.isFinite(v)||v<min||v>max)throw new IllegalArgumentException("Out of range: "+key);
        return v;
    }
    static int integer(JsonObject r,String key,int min,int max) {
        double v=number(r,key,min,max);if(v!=Math.rint(v))throw new IllegalArgumentException("Integer required: "+key);return (int)v;
    }
    static String json(Object value) {return JSON.toJson(value);}
    static JsonElement tree(Object value) {return JSON.toJsonTree(value);}
    static JsonObject obj(Object...pairs) {
        JsonObject o=new JsonObject();for(int i=0;i<pairs.length;i+=2)o.add(pairs[i].toString(),JSON.toJsonTree(pairs[i+1]));return o;
    }
}
