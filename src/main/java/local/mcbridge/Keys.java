package local.mcbridge;

import com.google.gson.*;
import com.mojang.blaze3d.platform.InputConstants;
import local.mcbridge.mixin.KeyMappingAccess;
import net.minecraft.client.KeyMapping;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.components.events.ContainerEventHandler;
import net.minecraft.client.gui.components.events.GuiEventListener;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.input.CharacterEvent;
import net.minecraft.client.input.KeyEvent;
import net.minecraft.client.input.MouseButtonEvent;
import net.minecraft.client.input.MouseButtonInfo;
import org.lwjgl.sdl.SDLKeyboard;
import java.util.*;
import java.util.concurrent.TimeUnit;

/**
 * Synthetic keyboard, text and mouse input. Everything is fed into the same vanilla entry points the window's
 * real events use, so key bindings, screens and widgets react exactly as they do for a player. Game thread only.
 */
final class Keys {
    private static final int LCTRL=224, LSHIFT=225, LALT=226;
    private static final Map<String,Integer> MODIFIERS=Map.of("shift",LSHIFT,"ctrl",LCTRL,"alt",LALT);
    private static final Map<String,Integer> MODIFIER_BITS=Map.of("shift",0x1,"ctrl",0x40,"alt",0x100);
    private static final Map<String,Integer> BUTTONS=Map.of("left",InputConstants.MOUSE_BUTTON_LEFT,"middle",InputConstants.MOUSE_BUTTON_MIDDLE,"right",InputConstants.MOUSE_BUTTON_RIGHT);
    /** Bindings whose state the bridge already drives every tick; pressing them here would fight mc_input. */
    private static final Set<String> RESERVED=Set.of("key.forward","key.back","key.left","key.right","key.jump","key.sneak","key.sprint","key.attack","key.use");
    private static final Map<String,String> ALIASES=Map.ofEntries(Map.entry("esc","escape"),Map.entry("return","enter"),Map.entry("del","delete"),Map.entry("ctrl","left.control"),Map.entry("shift","left.shift"),Map.entry("alt","left.alt"),Map.entry("pageup","page.up"),Map.entry("pagedown","page.down"),Map.entry("capslock","caps.lock"));

    private record Held(KeyEvent event, InputConstants.Key key, int[] modifiers, long releaseAt, long minTick) {}
    private static final List<Held> HELD=new ArrayList<>();
    /** Scancodes reported as physically down, with a use count because a modifier may back several keys. */
    private static final Map<Integer,Integer> DOWN=new HashMap<>();
    private static final Map<Integer,MouseButtonInfo> BUTTONS_DOWN=new LinkedHashMap<>();

    private Keys() {}

    /** Consulted by vanilla's physical key-state check, which the hidden window can never satisfy by itself. */
    static boolean isDown(int scancode) {return !DOWN.isEmpty() && DOWN.containsKey(scancode);}

    static void tick(Minecraft mc, long tick) {
        if(HELD.isEmpty())return;
        long now=System.nanoTime();
        for(Iterator<Held> i=HELD.iterator();i.hasNext();) {
            Held h=i.next();
            if(tick<h.minTick||now<h.releaseAt)continue;
            i.remove();release(mc,h);
        }
    }

    static void releaseAll(Minecraft mc) {
        for(Held h:new ArrayList<>(HELD))release(mc,h);
        HELD.clear();DOWN.clear();
        long window=mc.getWindow().handle();
        for(MouseButtonInfo b:new ArrayList<>(BUTTONS_DOWN.values()))mc.mouseHandler.onButton(window,b,InputConstants.RELEASE);
        BUTTONS_DOWN.clear();
    }

    static long heldRemainingMs() {
        long now=System.nanoTime(),max=0;
        for(Held h:HELD)max=Math.max(max,(h.releaseAt-now)/1000000);
        return Math.max(0,max);
    }

    /** One click of a binding, consumed by vanilla's own key handling later in the same tick. */
    static void click(KeyMapping mapping) {
        KeyMappingAccess access=(KeyMappingAccess)mapping;
        access.bridgeSetClickCount(access.bridgeClickCount()+1);
    }

    /** Reports a modifier as held until the start of the next tick, covering this tick's key handling. */
    static void holdModifierForTick(String name,long tick) {
        int code=MODIFIERS.get(name);
        DOWN.merge(code,1,Integer::sum);
        HELD.add(new Held(null,null,new int[]{code},0,tick+1));
    }

    static JsonObject key(Minecraft mc,JsonObject r,long tick) {
        String name=r.get("key").getAsString().trim().toLowerCase(Locale.ROOT);
        int holdMs=r.has("holdMs")?Bridge.integer(r,"holdMs",0,5000):0;
        List<String> mods=modifiers(r);
        InputConstants.Key key=resolve(mc,name);
        if(mc.options.keyFullscreen.matches(key))throw new IllegalArgumentException("The fullscreen key is blocked: the test window must stay hidden");
        if(key.getType()==InputConstants.Type.MOUSE)throw new IllegalArgumentException(name+" is bound to a mouse button; use mc_mouse in a screen or mc_interact/mc_input in the world");
        int scancode=key.getValue(), bits=0;
        for(String m:mods)bits|=MODIFIER_BITS.get(m);
        int keycode=SDLKeyboard.SDL_GetKeyFromScancode(scancode,(short)0,false);
        if(mods.contains("ctrl")&&keycode=='b')throw new IllegalArgumentException("Ctrl+B is blocked: it toggles the narrator, which speaks on the real desktop");
        for(Held h:HELD)if(h.key!=null&&h.key.equals(key))throw new IllegalStateException("Key is already held; wait for keysRemainingMs=0 or call mc_stop");
        KeyEvent event=Compat.keyEvent(scancode,keycode,bits);
        int[] codes=new int[mods.size()+1];codes[0]=scancode;
        for(int i=0;i<mods.size();i++)codes[i+1]=MODIFIERS.get(mods.get(i));
        for(int code:codes)DOWN.merge(code,1,Integer::sum);
        HELD.add(new Held(event,key,codes,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(holdMs),tick+1));
        mc.keyboardHandler.keyPress(mc.getWindow().handle(),InputConstants.PRESS,event);
        return Bridge.obj("ok",true,"tick",tick,"key",key.getName(),"holdMs",holdMs);
    }

    private static void release(Minecraft mc,Held h) {
        for(int code:h.modifiers)DOWN.computeIfPresent(code,(k,n)->n>1?n-1:null);
        if(h.event!=null)mc.keyboardHandler.keyPress(mc.getWindow().handle(),InputConstants.RELEASE,h.event);
    }

    private static InputConstants.Key resolve(Minecraft mc,String name) {
        if(name.startsWith("key.keyboard.")||name.startsWith("key.mouse."))return known(name);
        if(name.startsWith("key.")) {
            if(RESERVED.contains(name))throw new IllegalArgumentException(name+" is driven by mc_input/mc_interact; use those tools");
            KeyMapping mapping=KeyMapping.get(name);
            if(mapping==null)throw new IllegalArgumentException("Unknown key binding: "+name+". Known bindings: "+bindings(mc));
            if(mapping.isUnbound())throw new IllegalArgumentException("Key binding has no key assigned: "+name);
            return InputConstants.getKey(mapping.saveString());
        }
        return known("key.keyboard."+ALIASES.getOrDefault(name,name));
    }

    private static InputConstants.Key known(String name) {
        InputConstants.Key key;
        try {key=InputConstants.getKey(name);}catch(RuntimeException e) {key=null;}
        // getKey invents an entry for unknown names; real keys have a translated, non-identical display name or a small scancode.
        if(key==null||key==InputConstants.UNKNOWN||key.getValue()<0||(key.getType()==InputConstants.Type.KEYBOARD&&!name.equals(key.getName())))throw new IllegalArgumentException("Unknown key: "+name+" (examples: escape, enter, tab, backspace, e, 1, f3, left.shift, up, key.drop, key.playerlist)");
        return key;
    }

    static List<String> bindings(Minecraft mc) {
        List<String> names=new ArrayList<>();
        for(KeyMapping m:mc.options.keyMappings)if(!RESERVED.contains(m.getName()))names.add(m.getName());
        return names;
    }

    private static List<String> modifiers(JsonObject r) {
        List<String> mods=new ArrayList<>();
        if(r.has("modifiers"))for(JsonElement e:r.getAsJsonArray("modifiers")) {
            String m=e.getAsString();
            if(!MODIFIERS.containsKey(m))throw new IllegalArgumentException("Unknown modifier: "+m);
            if(!mods.contains(m))mods.add(m);
        }
        return mods;
    }

    static JsonObject type(Minecraft mc,JsonObject r,long tick) {
        Screen screen=requireScreen(mc,"typing");
        String text=r.get("text").getAsString();
        boolean replace=r.has("replace")&&r.get("replace").getAsBoolean();
        if(text.length()>1024)throw new IllegalArgumentException("Text is limited to 1024 characters per call");
        if(text.codePoints().anyMatch(c->c!='\n'&&(c<32||c==127)))throw new IllegalArgumentException("Text contains control characters; use mc_key for special keys (newline is allowed and presses Enter)");
        long window=mc.getWindow().handle();
        if(replace) {
            tap(mc,window,InputConstants.KEY_A,0x40,LCTRL);
            if(text.isEmpty())tap(mc,window,InputConstants.KEY_BACKSPACE,0,-1);
        }
        text.codePoints().forEach(c->{
            // A screen may replace itself while handling input (for example Enter in the chat box).
            if(mc.gui.screen()==null)return;
            if(c=='\n')tap(mc,window,InputConstants.KEY_RETURN,0,-1);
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

    /** Press and release in one go, for keys whose effect in a screen is immediate. */
    private static void tap(Minecraft mc,long window,int scancode,int bits,int modifierScancode) {
        KeyEvent event=Compat.keyEvent(scancode,SDLKeyboard.SDL_GetKeyFromScancode(scancode,(short)0,false),bits);
        if(modifierScancode>=0)DOWN.merge(modifierScancode,1,Integer::sum);
        try {
            mc.keyboardHandler.keyPress(window,InputConstants.PRESS,event);
            mc.keyboardHandler.keyPress(window,InputConstants.RELEASE,event);
        }finally {if(modifierScancode>=0)DOWN.computeIfPresent(modifierScancode,(k,n)->n>1?n-1:null);}
    }

    /** Esc exactly as a player presses it, so each screen runs its own close handling. */
    static void escape(Minecraft mc) {tap(mc,mc.getWindow().handle(),InputConstants.KEY_ESCAPE,0,-1);}

    static GuiEventListener deepFocus(ContainerEventHandler parent) {
        GuiEventListener focus=parent.getFocused();
        while(focus instanceof ContainerEventHandler c&&c.getFocused()!=null)focus=c.getFocused();
        return focus;
    }

    static JsonObject mouse(Minecraft mc,JsonObject r,long tick) {
        Screen screen=requireScreen(mc,"mouse input");
        String action=r.get("action").getAsString();
        var window=mc.getWindow();
        long handle=window.handle();
        double sx=window.getScreenWidth()/(double)window.getGuiScaledWidth(), sy=window.getScreenHeight()/(double)window.getGuiScaledHeight();
        double oldX=mc.mouseHandler.getScaledXPos(window), oldY=mc.mouseHandler.getScaledYPos(window);
        if(r.has("x")!=r.has("y"))throw new IllegalArgumentException("x and y must be given together");
        if(action.equals("move")&&!r.has("x"))throw new IllegalArgumentException("move requires x and y");
        if(r.has("x")) {
            double x=Bridge.number(r,"x",0,window.getGuiScaledWidth()), y=Bridge.number(r,"y",0,window.getGuiScaledHeight());
            mc.mouseHandler.onMove(handle,x*sx,y*sy,(x-oldX)*sx,(y-oldY)*sy);
            // Vanilla forwards movement to the screen only while the window is focused, which this one never is.
            if(!mc.isWindowActive()&&mc.gui.screen()==screen) {
                screen.mouseMoved(x,y);
                for(MouseButtonInfo b:new ArrayList<>(BUTTONS_DOWN.values()))if(mc.gui.screen()==screen)screen.mouseDragged(new MouseButtonEvent(x,y,b),x-oldX,y-oldY);
                if(mc.gui.screen()==screen)screen.afterMouseMove();
            }
            oldX=x;oldY=y;
        }
        int bits=0;List<String> mods=modifiers(r);
        for(String m:mods)bits|=MODIFIER_BITS.get(m);
        String buttonName=r.has("button")?r.get("button").getAsString():"left";
        if(!BUTTONS.containsKey(buttonName))throw new IllegalArgumentException("Unknown button: "+buttonName);
        int button=BUTTONS.get(buttonName);
        MouseButtonInfo info=new MouseButtonInfo(button,bits);
        for(String m:mods)DOWN.merge(MODIFIERS.get(m),1,Integer::sum);
        try {
            switch(action) {
                case "move" -> {}
                case "click" -> {
                    int count=r.has("count")?Bridge.integer(r,"count",1,2):1;
                    for(int i=0;i<count&&mc.gui.screen()!=null;i++) {
                        mc.mouseHandler.onButton(handle,info,InputConstants.PRESS);
                        mc.mouseHandler.onButton(handle,info,InputConstants.RELEASE);
                    }
                }
                case "down" -> {
                    if(BUTTONS_DOWN.containsKey(button))throw new IllegalStateException("Button is already down");
                    BUTTONS_DOWN.put(button,info);
                    mc.mouseHandler.onButton(handle,info,InputConstants.PRESS);
                }
                case "up" -> {
                    MouseButtonInfo down=BUTTONS_DOWN.remove(button);
                    if(down==null)throw new IllegalStateException("Button is not down");
                    mc.mouseHandler.onButton(handle,down,InputConstants.RELEASE);
                }
                case "scroll" -> {
                    double dy=r.has("scrollY")?Bridge.number(r,"scrollY",-100,100):0, dx=r.has("scrollX")?Bridge.number(r,"scrollX",-100,100):0;
                    if(dx==0&&dy==0)throw new IllegalArgumentException("scroll requires scrollY or scrollX");
                    mc.mouseHandler.onScroll(handle,dx,dy);
                }
                default -> throw new IllegalArgumentException("Unknown mouse action: "+action);
            }
        }finally {for(String m:mods)DOWN.computeIfPresent(MODIFIERS.get(m),(k,n)->n>1?n-1:null);}
        Screen now=mc.gui.screen();
        return Bridge.obj("ok",true,"tick",tick,"x",oldX,"y",oldY,"screen",now==null?null:now.getClass().getName(),"buttonsDown",BUTTONS_DOWN.size());
    }

    /** Buttons held across calls belong to the screen they were pressed in. */
    static void screenChanged(Minecraft mc) {
        if(BUTTONS_DOWN.isEmpty())return;
        long window=mc.getWindow().handle();
        for(MouseButtonInfo b:new ArrayList<>(BUTTONS_DOWN.values()))mc.mouseHandler.onButton(window,b,InputConstants.RELEASE);
        BUTTONS_DOWN.clear();
    }

    private static Screen requireScreen(Minecraft mc,String what) {
        Screen screen=mc.gui.screen();
        if(screen==null)throw new IllegalStateException("No screen is open; "+what+" needs an open screen (in the world use mc_input, mc_interact, mc_look or mc_key)");
        if(mc.gui.overlay()!=null)throw new IllegalStateException("A loading overlay is active; wait for it to finish");
        return screen;
    }
}
