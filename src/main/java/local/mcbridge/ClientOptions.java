package local.mcbridge;

import com.google.gson.*;
import net.minecraft.client.Minecraft;
import net.minecraft.client.OptionInstance;
import net.minecraft.server.level.ParticleStatus;
import net.minecraft.world.entity.HumanoidArm;
import net.minecraft.world.entity.player.ChatVisiblity;
import net.minecraft.world.entity.player.PlayerModelPart;
import java.util.*;
import java.util.function.Function;

/**
 * The client settings a test may change at runtime. Only settings that the server observes or that change what a
 * screenshot shows are exposed; anything that could unhide the window, make sound or break held inputs is not.
 */
final class ClientOptions {
    private interface Setter {void set(Minecraft mc,JsonElement value);}
    private record Entry(Function<Minecraft,Object> get,Setter set) {}
    private static final Map<String,Entry> ENTRIES=new LinkedHashMap<>();
    private static final Map<String,PlayerModelPart> PARTS=new LinkedHashMap<>();
    private static boolean reload;

    static {
        PARTS.put("cape",PlayerModelPart.CAPE);PARTS.put("jacket",PlayerModelPart.JACKET);PARTS.put("leftSleeve",PlayerModelPart.LEFT_SLEEVE);PARTS.put("rightSleeve",PlayerModelPart.RIGHT_SLEEVE);
        PARTS.put("leftPantsLeg",PlayerModelPart.LEFT_PANTS_LEG);PARTS.put("rightPantsLeg",PlayerModelPart.RIGHT_PANTS_LEG);PARTS.put("hat",PlayerModelPart.HAT);
        // Sent to the server in the client-information packet.
        ENTRIES.put("language",new Entry(mc->mc.options.languageCode,(mc,v)->{
            String code=v.getAsString().toLowerCase(Locale.ROOT);
            if(mc.getLanguageManager().getLanguage(code)==null)throw new IllegalArgumentException("language: unknown language code "+code+" (examples: en_us, zh_cn)");
            if(code.equals(mc.options.languageCode))return;
            // Same steps as the language screen: select, store, reload so the client's own texts change too.
            mc.getLanguageManager().setSelected(code);mc.options.languageCode=code;reload=true;
        }));
        integer("viewDistance",mc->mc.options.renderDistance());
        enumeration("chatVisibility",ChatVisiblity.class,mc->mc.options.chatVisibility());
        bool("chatColors",mc->mc.options.chatColors());
        enumeration("mainHand",HumanoidArm.class,mc->mc.options.mainHand());
        ENTRIES.put("skinParts",new Entry(mc->{
            Map<String,Boolean> parts=new LinkedHashMap<>();
            PARTS.forEach((name,part)->parts.put(name,mc.options.isModelPartEnabled(part)));
            return parts;
        },(mc,v)->{
            for(var e:v.getAsJsonObject().entrySet()) {
                PlayerModelPart part=PARTS.get(e.getKey());
                if(part==null)throw new IllegalArgumentException("skinParts: unknown part "+e.getKey()+" (parts: "+String.join(", ",PARTS.keySet())+")");
                mc.options.setModelPart(part,flag("skinParts."+e.getKey(),e.getValue()));
            }
        }));
        bool("allowServerListing",mc->mc.options.allowServerListing());
        enumeration("particles",ParticleStatus.class,mc->mc.options.particles());
        // Change what is rendered or how the player moves.
        integer("simulationDistance",mc->mc.options.simulationDistance());
        ENTRIES.put("guiScale",new Entry(mc->mc.options.guiScale().get(),(mc,v)->{set("guiScale",mc.options.guiScale(),whole("guiScale",v));mc.resizeGui();}));
        integer("fov",mc->mc.options.fov());
        ENTRIES.put("gamma",new Entry(mc->mc.options.gamma().get(),(mc,v)->set("gamma",mc.options.gamma(),v.getAsDouble())));
        bool("autoJump",mc->mc.options.autoJump());
        bool("bobView",mc->mc.options.bobView());
        ENTRIES.put("hideGui",new Entry(mc->mc.gui.hud.isHidden(),(mc,v)->{if(mc.gui.hud.isHidden()!=flag("hideGui",v))mc.gui.hud.toggle();}));
        ENTRIES.put("debugOverlay",new Entry(mc->mc.debugEntries.isOverlayVisible(),(mc,v)->mc.debugEntries.setOverlayVisible(flag("debugOverlay",v))));
        ENTRIES.put("advancedItemTooltips",new Entry(mc->mc.options.advancedItemTooltips,(mc,v)->mc.options.advancedItemTooltips=flag("advancedItemTooltips",v)));
    }

    private ClientOptions() {}

    private static void integer(String name,Function<Minecraft,OptionInstance<Integer>> option) {
        ENTRIES.put(name,new Entry(mc->option.apply(mc).get(),(mc,v)->set(name,option.apply(mc),whole(name,v))));
    }
    private static void bool(String name,Function<Minecraft,OptionInstance<Boolean>> option) {
        ENTRIES.put(name,new Entry(mc->option.apply(mc).get(),(mc,v)->set(name,option.apply(mc),flag(name,v))));
    }
    private static <E extends Enum<E>> void enumeration(String name,Class<E> type,Function<Minecraft,OptionInstance<E>> option) {
        ENTRIES.put(name,new Entry(mc->option.apply(mc).get().name(),(mc,v)->{
            E value;
            try {value=Enum.valueOf(type,v.getAsString().toUpperCase(Locale.ROOT));}
            catch(RuntimeException e) {throw new IllegalArgumentException(name+": expected one of "+Arrays.toString(type.getEnumConstants()));}
            set(name,option.apply(mc),value);
        }));
    }
    private static int whole(String name,JsonElement v) {
        double d=v.getAsDouble();
        if(d!=Math.rint(d))throw new IllegalArgumentException(name+": integer required");
        return (int)d;
    }
    private static boolean flag(String name,JsonElement v) {
        if(!v.isJsonPrimitive()||!v.getAsJsonPrimitive().isBoolean())throw new IllegalArgumentException(name+": true or false required");
        return v.getAsBoolean();
    }
    /** OptionInstance.set silently replaces an illegal value with the default or the nearest legal one, so reject it up front. */
    private static <T> void set(String name,OptionInstance<T> option,T value) {
        Optional<T> valid=option.values().validateValue(value);
        if(valid.isEmpty())throw new IllegalArgumentException(name+": value out of range: "+value);
        if(!valid.get().equals(value))throw new IllegalArgumentException(name+": "+value+" is not available right now (nearest allowed value: "+valid.get()+")");
        option.set(value);
    }

    static JsonObject apply(Minecraft mc,JsonObject r,long tick) {
        reload=false;
        List<String> changed=new ArrayList<>();
        if(r.has("set")) {
            JsonObject set=r.getAsJsonObject("set");
            for(String name:set.keySet())if(!ENTRIES.containsKey(name))throw new IllegalArgumentException("Unknown option: "+name+" (options: "+String.join(", ",ENTRIES.keySet())+")");
            for(var e:set.entrySet()) {
                Entry entry=ENTRIES.get(e.getKey());
                String before=Bridge.json(entry.get.apply(mc));
                try {entry.set.set(mc,e.getValue());}
                catch(IllegalArgumentException x) {throw x;}
                catch(RuntimeException x) {throw new IllegalArgumentException(e.getKey()+": invalid value "+e.getValue());}
                if(!before.equals(Bridge.json(entry.get.apply(mc))))changed.add(e.getKey());
            }
            // Writes options.txt and sends the new client information to the server when it differs, as the settings screens do.
            if(!changed.isEmpty())mc.options.save();
            if(reload)mc.reloadResourcePacks();
        }
        JsonObject values=new JsonObject();
        ENTRIES.forEach((name,entry)->values.add(name,Bridge.tree(entry.get.apply(mc))));
        JsonObject o=Bridge.obj("ok",true,"tick",tick,"changed",changed,"resourceReload",reload);
        o.add("options",values);
        return o;
    }
}
