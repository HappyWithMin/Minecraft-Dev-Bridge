package local.mcbridge;

import com.google.gson.*;
import com.mojang.blaze3d.platform.InputConstants;
import net.minecraft.client.*;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.components.events.ContainerEventHandler;
import net.minecraft.client.gui.components.events.GuiEventListener;
import net.minecraft.client.input.CharacterEvent;
import net.minecraft.client.input.MouseButtonInfo;
import net.minecraft.client.input.PreeditEvent;
import org.lwjgl.sdl.SDLKeyboard;
import java.util.*;
import static org.lwjgl.sdl.SDLKeycode.*;
import static org.lwjgl.sdl.SDLScancode.*;
import static local.mcbridge.Bridge.*;

/** 只在专用客户端游戏线程派发。正数为 SDL 扫描码，负数为鼠标按钮。 */
public final class VirtualInput {
    private static final Map<Integer,Held> held = new LinkedHashMap<>();
    private static final long MS = 1_000_000L;
    private static final int PRESS = 1, REPEAT = -1, RELEASE = 0;
    private static final class Held {
        final long until;
        final boolean text;
        long repeatAt;
        Held(long now, int duration, boolean text, boolean repeat) {
            until = now + duration * MS;
            this.text = text;
            repeatAt = repeat ? now + 450 * MS : Long.MAX_VALUE;
        }
    }
    // Vanilla sends the change of shift state at the end of the tick. Don't click ahead of it.
    private static final Set<Integer> delayedClicks=new LinkedHashSet<>();
    private static long clickDeadline;
    private static Screen screen;
    private static Object player;
    private static String clipboard = "";
    public static String clipboard() { return clipboard; }
    public static void clipboard(String value) { clipboard = value; }
    private static int locks;
    private static boolean preediting;
    private static long events;
    private static JsonObject lastKey;

    private VirtualInput() {}
    public static boolean isDown(int scan) { return held.containsKey(scan); }
    static boolean busy() { return !held.isEmpty() || preediting; }

    // Keep shared keys held across segment boundaries. Re-presses can change sprint and jump timing.
    static void movement(Minecraft mc, List<String> actions) {
        var desired = new LinkedHashSet<Integer>();
        for (String action : actions) {
            if (!desired.add(resolve(mc,new JsonPrimitive(action))))
                throw new IllegalArgumentException("Movement bindings overlap");
        }
        for (int key : List.copyOf(held.keySet()).reversed()) if (!desired.contains(key)) up(mc,key);
        for (int key : desired) if (!held.containsKey(key)) press(mc,key,10000,false,false);
    }

    private static int modifier(int scan) {
        return switch (scan) {
            case SDL_SCANCODE_LSHIFT -> SDL_KMOD_LSHIFT;
            case SDL_SCANCODE_RSHIFT -> SDL_KMOD_RSHIFT;
            case SDL_SCANCODE_LCTRL -> SDL_KMOD_LCTRL;
            case SDL_SCANCODE_RCTRL -> SDL_KMOD_RCTRL;
            case SDL_SCANCODE_LALT -> SDL_KMOD_LALT;
            case SDL_SCANCODE_RALT -> SDL_KMOD_RALT;
            case SDL_SCANCODE_LGUI -> SDL_KMOD_LGUI;
            case SDL_SCANCODE_RGUI -> SDL_KMOD_RGUI;
            case SDL_SCANCODE_MODE -> SDL_KMOD_MODE;
            default -> 0;
        };
    }

    private static int modifiers() {
        int mods = locks;
        for (int scan : held.keySet()) mods |= modifier(scan);
        return mods;
    }

    private static int resolve(Minecraft mc, JsonElement value) {
        if (value.isJsonPrimitive() && value.getAsJsonPrimitive().isNumber()) {
            int code = value.getAsInt();
            if (code > 0 && code < SDL_SCANCODE_COUNT && code == value.getAsDouble()) return code;
            throw new IllegalArgumentException("Invalid SDL scancode");
        }
        String id = value.getAsString();
        Options o = mc.options;
        KeyMapping mapping = switch (id) {
            case "forward" -> o.keyUp;
            case "back" -> o.keyDown;
            case "left" -> o.keyLeft;
            case "right" -> o.keyRight;
            case "jump" -> o.keyJump;
            case "sneak" -> o.keyShift;
            case "sprint" -> o.keySprint;
            case "use" -> o.keyUse;
            case "attack" -> o.keyAttack;
            default -> id.startsWith("bind:") ? KeyMapping.get(id.substring(5)) : null;
        };
        if (mapping == null || mapping.isUnbound()) throw new IllegalArgumentException("Unknown or unbound action: " + id);
        var key = InputConstants.getKey(mapping.saveString());
        int code = key.getValue();
        boolean mouse = key.getType() == InputConstants.Type.MOUSE;
        if (code <= 0 || code >= SDL_SCANCODE_COUNT || (mouse && code > 32))
            throw new IllegalArgumentException("Unsupported binding: " + mapping.saveString());
        return mouse ? -code : code;
    }

    private static void dispatch(Minecraft mc, int code, int action, boolean text) {
        long window = mc.getWindow().handle();
        int mods = modifiers();
        events++;
        if (code < 0) {
            mc.mouseHandler.onButton(window, new MouseButtonInfo(-code,mods), action);
            return;
        }
        int key = SDLKeyboard.SDL_GetKeyFromScancode(code, (short)mods, true);
        var event = InputCompat.event(code,key,mods,action == REPEAT);
        Screen before = mc.gui.screen();
        mc.keyboardHandler.keyPress(window,action,event);
        lastKey = obj("scan",code,"keycode",key,"modifiers",mods,"action",action == RELEASE ? "up" : action == REPEAT ? "repeat" : "down");
        // 组合键不产生额外字符，切换界面的热键不能落到刚打开的输入框。
        if (action != RELEASE && text && before != null && before == mc.gui.screen()
                && (mods & (SDL_KMOD_CTRL|SDL_KMOD_ALT|SDL_KMOD_GUI)) == 0) {
            int cp = SDLKeyboard.SDL_GetKeyFromScancode(code, (short)mods, false);
            if (Character.isValidCodePoint(cp) && !Character.isISOControl(cp)) {
                mc.keyboardHandler.textInput(window,Character.toString(cp));
                preediting = false;
            }
        }
    }

    private static void press(Minecraft mc, int code, int duration, boolean text, boolean repeat) {
        if (held.size() >= 64) throw new IllegalStateException("Too many held inputs");
        if (isDown(code)) throw new IllegalStateException("Already held: " + code);
        if (code==SDL_SCANCODE_F11 || (code>0 && !mc.options.keyFullscreen.isUnbound() && InputConstants.getKey(mc.options.keyFullscreen.saveString()).getValue()==code))
            throw new IllegalArgumentException("The fullscreen key is blocked");
        if(code==SDL_SCANCODE_B && (modifiers() & SDL_KMOD_CTRL)!=0)
            throw new IllegalArgumentException("Ctrl+B toggles the narrator and is blocked");
        int lock = switch (code) {
            case SDL_SCANCODE_CAPSLOCK -> SDL_KMOD_CAPS;
            case SDL_SCANCODE_NUMLOCKCLEAR -> SDL_KMOD_NUM;
            case SDL_SCANCODE_SCROLLLOCK -> SDL_KMOD_SCROLL;
            default -> 0;
        };
        locks ^= lock;
        held.put(code, new Held(System.nanoTime(),duration,text,repeat && code > 0 && lock == 0 && modifier(code) == 0));
        dispatch(mc,code,PRESS,text);
    }

    private static void up(Minecraft mc, int code) {
        if (held.remove(code) != null) dispatch(mc,code,RELEASE,false);
    }

    private static void cancelPreedit(Minecraft mc) {
        if (!preediting) return;
        preediting = false;
        mc.keyboardHandler.textEditing(mc.getWindow().handle(),null);
    }

    static void release(Minecraft mc) {
        delayedClicks.clear();
        for (int code : List.copyOf(held.keySet()).reversed()) {
            try { up(mc,code); }
            catch (RuntimeException error) { System.err.println("[Minecraft Dev Bridge] Release failed: " + error); }
        }
        cancelPreedit(mc);
    }

    static void stop(Minecraft mc) {
        release(mc);
        locks = 0;
    }

    private static void syncContext(Minecraft mc) {
        if (player != mc.player || screen != mc.gui.screen()) {
            release(mc);
            player = mc.player;
            screen = mc.gui.screen();
        }
    }

    static void tick(Minecraft mc) {
        syncContext(mc);
        long now = System.nanoTime();
        if (!delayedClicks.isEmpty()) {
            var pending=List.copyOf(delayedClicks);
            delayedClicks.clear();
            if(now<clickDeadline&&mc.gui.screen()==null&&mc.gui.overlay()==null&&mc.player!=null) {
                int remaining=(int)Math.max(1,(clickDeadline-now)/MS);
                for(int code:pending)press(mc,code,remaining,false,false);
            }
        }
        if (held.isEmpty()) return;
        var keys = List.copyOf(held.keySet());
        for (int code : keys.reversed()) if (held.get(code).until <= now) up(mc,code);
        for (var entry : held.entrySet()) {
            var key = entry.getValue();
            if (now >= key.repeatAt) {
                key.repeatAt = now + 50 * MS;
                dispatch(mc,entry.getKey(),REPEAT,key.text);
            }
        }
    }

    static long remainingMs() {
        long now = System.nanoTime(), until = delayedClicks.isEmpty()?now:Math.max(now,clickDeadline);
        for (Held key : held.values()) until = Math.max(until,key.until);
        return (until-now)/MS;
    }

    static JsonObject status(Minecraft mc) {
        var keys = new JsonArray();
        var buttons = new JsonArray();
        for (int code : held.keySet()) {
            if (code < 0) buttons.add(-code);
            else keys.add(code);
        }
        return obj("virtualFocus",mc.isWindowActive(),"scancodes",keys,"buttons",buttons,"modifiers",modifiers(),"shift",mc.hasShiftDown(),
            "ctrl",mc.hasControlDown(),"alt",mc.hasAltDown(),"virtualGrab",mc.mouseHandler.isMouseGrabbed(),
            "preedit",preediting,"events",events,"lastKey",lastKey);
    }

    static JsonObject bindings(Minecraft mc) {
        var bindings = new JsonObject();
        for (var k : mc.options.keyMappings) {
            var value = InputConstants.getKey(k.saveString());
            String type = value.getType() == InputConstants.Type.MOUSE ? "button" : "scan";
            bindings.add(k.getName(),obj("key",k.saveString(),type,value.getValue(),"down",k.isDown()));
        }
        return bindings;
    }

    static JsonObject execute(Minecraft mc, String op, JsonObject r) {
        syncContext(mc);
        Screen current = mc.gui.screen();
        if (r.has("screen") && !(current == null ? "" : current.getClass().getName()).equals(string(r,"screen")))
            throw new IllegalStateException("Screen changed; inspect status first");
        if (current == null && mc.player == null) throw new IllegalStateException("No interactive screen or world");
        if (mc.gui.overlay() != null && !"up".equals(r.has("action") ? string(r,"action") : ""))
            throw new IllegalStateException("Wait for the overlay to close");
        try {
            switch (op) {
                case "input", "key" -> keyboard(mc,r,op.equals("input"));
                case "mouse" -> {
                    List<Integer> own=new ArrayList<>();
                    try {
                        if(r.has("modifiers"))for(var value:r.getAsJsonArray("modifiers")) {
                            int code=resolve(mc,value);
                            if(modifier(code)==0)throw new IllegalArgumentException("Not a modifier");
                            if(!isDown(code)){own.add(code);press(mc,code,0,false,false);}
                        }
                        int count=r.has("count")?integer(r,"count",1,2):1;
                        if(count>1&&current==null)throw new IllegalStateException("Double click requires a screen");
                        for(int i=0;i<count&&mc.gui.screen()==current;i++)mouse(mc,r);
                    } finally {for(int key:own.reversed())up(mc,key);}
                }
                case "text" -> text(mc,r);
                default -> throw new IllegalArgumentException("Unknown input operation");
            }
            return obj("ok",true,"input",status(mc),"inputRemainingMs",remainingMs());
        } catch (RuntimeException e) {
            release(mc);
            throw e;
        }
    }

    private static void keyboard(Minecraft mc, JsonObject r, boolean replace) {
        String action = replace ? "down" : string(r,"action");
        if (!Set.of("tap","down","up","repeat").contains(action)) throw new IllegalArgumentException("Invalid key action");
        int duration = action.equals("down") ? integer(r,"durationMs",1,10000) : 0;
        boolean type = !replace && (!r.has("text") || r.get("text").getAsBoolean());
        var keys = new ArrayList<Integer>();
        for (var k : r.getAsJsonArray("keys")) {
            if (replace && mc.gui.screen()!=null && k.getAsJsonPrimitive().isString() && !k.getAsString().startsWith("bind:"))
                throw new IllegalStateException("Close the current screen before moving");
            int key = resolve(mc,k);
            if (keys.contains(key) || keys.size() >= 16) throw new IllegalArgumentException("Duplicate or too many keys");
            keys.add(key);
        }
        if(replace) {
            release(mc);
            if(mc.player!=null && mc.gui.screen()==null &&
                r.getAsJsonArray("keys").asList().contains(new JsonPrimitive("sneak"))!=mc.player.isShiftKeyDown()){
                for(String click:List.of("use","attack"))if(r.getAsJsonArray("keys").asList().contains(new JsonPrimitive(click))){
                    int code=resolve(mc,new JsonPrimitive(click));
                    if(keys.remove(Integer.valueOf(code)))delayedClicks.add(code);
                }
                clickDeadline=System.nanoTime()+duration*MS;
            }
        }
        if (action.equals("up")) {
            for (int key : keys.reversed()) up(mc,key);
            return;
        }
        if (keys.isEmpty() && !replace) throw new IllegalArgumentException("Missing key");
        if (action.equals("repeat")) {
            for (int key : keys) if (!isDown(key) || key < 0) throw new IllegalArgumentException("Repeat requires held keyboard keys");
            dispatch(mc,keys.getLast(),REPEAT,type);
            return;
        }
        // tap 在下一游戏刻松开，让轮询键位的模组也能观察到一次按下。
        for (int key : keys) {
            if (isDown(key) && modifier(key) != 0) continue;
            if (isDown(key) && held.get(key).until <= System.nanoTime()) up(mc,key);
            press(mc,key,duration,type,!replace && duration > 0 && (!r.has("autoRepeat") || r.get("autoRepeat").getAsBoolean()));
        }
    }

    private static void mouse(Minecraft mc, JsonObject r) {
        String action = string(r,"action");
        if (!Set.of("move","scroll","click","down","up").contains(action)) throw new IllegalArgumentException("Invalid mouse action");
        boolean moving = action.equals("move");
        boolean button = !moving && !action.equals("scroll");
        int code = button ? -integer(r,"button",1,32) : 0;
        int duration = action.equals("down") ? integer(r,"durationMs",1,10000) : 0;
        var w = mc.getWindow();
        var mouse = mc.mouseHandler;
        double dx = r.has("dx") ? number(r,"dx",-65536,65536) : 0;
        double dy = r.has("dy") ? number(r,"dy",-65536,65536) : 0;
        if (r.has("x") || moving) {
            boolean world = mc.gui.screen() == null;
            double x, y;
            if (r.has("x")) {
                if (world) throw new IllegalStateException("No screen is open; use move with dx/dy to turn in game");
                String space = r.has("space") ? string(r,"space") : "gui";
                double width, height;
                switch (space) {
                    case "gui" -> { width = w.getGuiScaledWidth(); height = w.getGuiScaledHeight(); }
                    case "normalized" -> { width = 1; height = 1; }
                    case "pixels" -> { width = w.getWidth(); height = w.getHeight(); }
                    default -> throw new IllegalArgumentException("Unknown coordinate space");
                }
                x = number(r,"x",0,width) * w.getScreenWidth() / width;
                y = number(r,"y",0,height) * w.getScreenHeight() / height;
            } else if (world) {
                if (!mouse.isMouseGrabbed()) throw new IllegalStateException("Game input is not active");
                x = w.getScreenWidth()/2.0;
                y = w.getScreenHeight()/2.0;
            } else {
                x = (mouse.getScaledXPos(w) + dx) * w.getScreenWidth() / w.getGuiScaledWidth();
                y = (mouse.getScaledYPos(w) + dy) * w.getScreenHeight() / w.getGuiScaledHeight();
            }
            mouse.onMove(w.handle(),x,y,world ? dx : 0,world ? dy : 0);
            // 同一 RPC 内先完成悬停和拖拽，再派发按下、松开或滚动。
            mouse.handleAccumulatedMovement();
        }
        switch (action) {
            case "scroll" -> { mouse.onScroll(w.handle(),dx,dy); events++; }
            case "down" -> press(mc,code,duration,false,false);
            case "click" -> {
                press(mc,code,0,false,false);
                if (mc.gui.screen()!=null) up(mc,code);
            }
            case "up" -> up(mc,code);
            default -> events++;
        }
    }

    static JsonObject type(Minecraft mc,JsonObject r,long tick) {
        syncContext(mc);
        if(mc.gui.screen()==null || mc.gui.overlay()!=null)throw new IllegalStateException("Wait for an open text input");
        String text=r.get("text").getAsString();
        boolean replace=r.has("replace")&&r.get("replace").getAsBoolean();
        if(text.length()>1024)throw new IllegalArgumentException("Text is limited to 1024 characters per call");
        if(text.codePoints().anyMatch(c->c!='\n'&&(c<32||c==127)))throw new IllegalArgumentException("Text contains control characters; use mc_key for special keys (newline is allowed and presses Enter)");
        long window=mc.getWindow().handle();
        cancelPreedit(mc);
        if(replace) {
            tap(mc,SDL_SCANCODE_A,true);
            if(text.isEmpty())tap(mc,SDL_SCANCODE_BACKSPACE,false);
        }
        text.codePoints().forEach(c->{
            // A screen may replace itself while handling input (for example Enter in the chat box).
            if(mc.gui.screen()==null)return;
            if(c=='\n')tap(mc,SDL_SCANCODE_RETURN,false);
            else mc.keyboardHandler.charTyped(window,new CharacterEvent(c));
        });
        JsonObject result=Bridge.obj("ok",true,"tick",tick,"typed",text.codePointCount(0,text.length()));
        Screen now=mc.gui.screen();
        result.addProperty("screen",now==null?null:now.getClass().getName());
        GuiEventListener focus=now==null?null:deepFocus(now);
        result.addProperty("focused",focus==null?null:focus.getClass().getName());
        if(focus instanceof EditBox box)result.addProperty("value",box.getValue());
        return result;
    }

    private static void tap(Minecraft mc,int code,boolean ctrl) {
        boolean own=ctrl && !mc.hasControlDown();
        if(isDown(code))throw new IllegalStateException("Key already held");
        try {
            if(own)press(mc,SDL_SCANCODE_LCTRL,0,false,false);
            press(mc,code,0,false,false);
        } finally {
            try {up(mc,code);} finally {if(own)up(mc,SDL_SCANCODE_LCTRL);}
        }
    }

    static void escape(Minecraft mc) {tap(mc,SDL_SCANCODE_ESCAPE,false);}

    static void action(Minecraft mc,String op) {
        String key=switch(op) {
            case "inventory" -> "bind:key.inventory";
            case "swap_hands" -> "bind:key.swapOffhand";
            case "pick" -> "bind:key.pickItem";
            default -> "bind:key.drop";
        };
        List<?> keys=op.equals("drop_stack")?List.of(SDL_SCANCODE_LCTRL,key):List.of(key);
        execute(mc,"key",obj("keys",keys,"action","tap","text",false));
    }

    static GuiEventListener deepFocus(ContainerEventHandler parent) {
        GuiEventListener focus=parent.getFocused();
        while(focus instanceof ContainerEventHandler c&&c.getFocused()!=null)focus=c.getFocused();
        return focus;
    }

    private static void text(Minecraft mc, JsonObject r) {
        String value = string(r,"text"), action = string(r,"action");
        if (value.length()>4096 || value.indexOf(0)>=0 || value.codePoints().anyMatch(c -> c>=0xd800 && c<=0xdfff))
            throw new IllegalArgumentException("Invalid text");
        if (!action.equals("clipboard") && mc.gui.screen()==null) throw new IllegalStateException("Open a text input first");
        long window = mc.getWindow().handle();
        switch (action) {
            case "preedit" -> {
                int length = value.codePointCount(0,value.length());
                int caret = r.has("caret") ? integer(r,"caret",0,length) : length;
                preediting = !value.isEmpty();
                mc.keyboardHandler.textEditing(window,preediting ? PreeditEvent.fromSdlTextEditing(value,caret,0) : null);
            }
            case "type" -> {
                mc.keyboardHandler.textInput(window,value);
                preediting = false;
            }
            case "clipboard","paste" -> {
                clipboard(value);
                if (action.equals("paste")) {
                    cancelPreedit(mc);
                    boolean ownCtrl = !mc.hasControlDown();
                    if (ownCtrl) press(mc,SDL_SCANCODE_LCTRL,0,false,false);
                    press(mc,SDL_SCANCODE_V,0,false,false);
                    up(mc,SDL_SCANCODE_V);
                    if (ownCtrl) up(mc,SDL_SCANCODE_LCTRL);
                }
            }
            default -> throw new IllegalArgumentException("Invalid text action");
        }
        events++;
    }
}
