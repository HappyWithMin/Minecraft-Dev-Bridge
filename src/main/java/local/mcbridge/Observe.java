package local.mcbridge;

import com.google.gson.*;
import com.mojang.brigadier.ParseResults;
import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.suggestion.Suggestion;
import local.mcbridge.mixin.BossAccess;
import local.mcbridge.mixin.HudAccess;
import local.mcbridge.mixin.ScreenAccess;
import local.mcbridge.mixin.TabAccess;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.multiplayer.ClientSuggestionProvider;
import net.minecraft.client.multiplayer.PlayerInfo;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.Style;
import net.minecraft.network.chat.numbers.StyledFormat;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.scores.DisplaySlot;
import net.minecraft.world.scores.Objective;
import net.minecraft.world.scores.PlayerScoreEntry;
import net.minecraft.world.scores.PlayerTeam;
import net.minecraft.world.scores.Scoreboard;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** What the server shows the player, as data: received text with its click actions, HUD state and what the crosshair is on. */
public final class Observe {
    private static final int CAPACITY=500;
    private record Click(String text,ClickEvent event,String hover) {}
    private record Event(long seq,long tick,String time,String type,String text,List<Click> clicks) {}
    private static final ArrayDeque<Event> EVENTS=new ArrayDeque<>();
    private static long sequence;

    private Observe() {}

    /** Called from the game's own chat and HUD setters, so it records exactly what the player was shown. */
    public static void record(String type,Component component) {
        if(!Bridge.enabled()||component==null)return;
        List<Click> clicks=new ArrayList<>();
        component.visit((style,text)->{
            ClickEvent click=style.getClickEvent();
            if(click!=null&&clicks.size()<16) {
                HoverEvent hover=style.getHoverEvent();
                clicks.add(new Click(text,click,hover instanceof HoverEvent.ShowText show?show.value().getString():null));
            }
            return Optional.empty();
        },Style.EMPTY);
        if(EVENTS.size()>=CAPACITY)EVENTS.removeFirst();
        EVENTS.addLast(new Event(++sequence,Bridge.currentTick(),Instant.now().toString(),type,component.getString(),clicks));
    }

    static long latest() {return sequence;}

    static JsonObject events(JsonObject r) {
        long since=r.has("since")?(long)Bridge.number(r,"since",0,Long.MAX_VALUE):0;
        int limit=r.has("limit")?Bridge.integer(r,"limit",1,200):50;
        Set<String> types=new HashSet<>();
        if(r.has("types"))for(JsonElement e:r.getAsJsonArray("types"))types.add(e.getAsString());
        String contains=r.has("contains")?r.get("contains").getAsString():null;
        JsonArray out=new JsonArray();
        List<Event> matched=new ArrayList<>();
        for(Event e:EVENTS)if(e.seq>since&&(types.isEmpty()||types.contains(e.type))&&(contains==null||e.text.contains(contains)))matched.add(e);
        // The newest entries win when there are more than the limit; the caller pages forward with since.
        boolean truncated=matched.size()>limit;
        for(Event e:truncated&&since==0?matched.subList(matched.size()-limit,matched.size()):matched.subList(0,Math.min(limit,matched.size()))) {
            JsonObject o=Bridge.obj("seq",e.seq,"tick",e.tick,"time",e.time,"type",e.type,"text",e.text);
            if(!e.clicks.isEmpty()) {
                JsonArray clicks=new JsonArray();
                for(int i=0;i<e.clicks.size();i++) {
                    Click c=e.clicks.get(i);
                    JsonObject click=Bridge.obj("index",i,"text",c.text,"action",c.event.action().getSerializedName(),"value",value(c.event));
                    if(c.hover!=null)click.addProperty("hover",c.hover);
                    clicks.add(click);
                }
                o.add("clicks",clicks);
            }
            out.add(o);
        }
        JsonObject result=Bridge.obj("ok",true,"latest",sequence,"oldest",EVENTS.isEmpty()?0:EVENTS.peekFirst().seq,"truncated",truncated);
        result.add("events",out);
        return result;
    }

    private static String value(ClickEvent event) {
        return switch(event) {
            case ClickEvent.RunCommand c -> c.command();
            case ClickEvent.SuggestCommand c -> c.command();
            case ClickEvent.OpenUrl c -> c.uri().toString();
            case ClickEvent.CopyToClipboard c -> c.value();
            case ClickEvent.ChangePage c -> String.valueOf(c.page());
            case ClickEvent.Custom c -> c.id()+c.payload().map(tag->" "+tag).orElse("");
            default -> event.toString();
        };
    }

    /** Performs the click a player makes on a piece of chat text, through the handler the chat screen itself uses. */
    static JsonObject clickText(Minecraft mc,JsonObject r,long tick) {
        long seq=(long)Bridge.number(r,"seq",1,Long.MAX_VALUE);
        int index=r.has("index")?Bridge.integer(r,"index",0,15):0;
        Event event=null;
        for(Event e:EVENTS)if(e.seq==seq)event=e;
        if(event==null)throw new IllegalArgumentException("No such event (it may have left the 500-entry buffer); read mc_events again");
        if(index>=event.clicks.size())throw new IllegalArgumentException("That event has "+event.clicks.size()+" clickable part(s)");
        ClickEvent click=event.clicks.get(index).event;
        String action=click.action().getSerializedName();
        // Opening links and files or touching the clipboard would act on the real desktop; report them instead.
        if(click instanceof ClickEvent.OpenUrl||click instanceof ClickEvent.OpenFile||click instanceof ClickEvent.CopyToClipboard)
            return Bridge.obj("ok",true,"tick",tick,"action",action,"value",value(click),"performed",false,"reason","Not performed outside the game; the value is returned instead");
        if(click instanceof ClickEvent.SuggestCommand)
            return Bridge.obj("ok",true,"tick",tick,"action",action,"value",value(click),"performed",false,"reason","A suggestion only fills the chat box; send it with mc_chat or mc_client_command if the player would");
        ScreenAccess.bridgeHandleGameClickEvent(click,mc,mc.gui.screen());
        Screen now=mc.gui.screen();
        return Bridge.obj("ok",true,"tick",tick,"action",action,"value",value(click),"performed",true,"screen",now==null?null:now.getClass().getName());
    }

    /** Asks for completions the way the chat box does: local command tree first, the server for plugin-provided ones. */
    static void complete(Minecraft mc,JsonObject r,CompletableFuture<JsonObject> result,long tick) {
        if(mc.player==null)throw new IllegalStateException("Client is not in a world");
        String text=r.get("text").getAsString();
        if(text.length()>256||text.contains("\n"))throw new IllegalArgumentException("text must be one line of at most 256 characters");
        boolean command=text.startsWith("/");
        String input=command?text.substring(1):text;
        if(!command)throw new IllegalArgumentException("Completions are requested for commands; start the text with /");
        var connection=mc.player.connection;
        ParseResults<ClientSuggestionProvider> parse=connection.getCommands().parse(new StringReader(input),connection.getSuggestionsProvider());
        // Plugin completions are answered by the server; do not wait for a reply that never comes.
        connection.getCommands().getCompletionSuggestions(parse,input.length()).orTimeout(5,TimeUnit.SECONDS).whenComplete((suggestions,error)->mc.execute(()->{
            if(error!=null) {result.completeExceptionally(new IllegalStateException(error instanceof TimeoutException?"The server did not answer the completion request within 5 seconds":"Completion failed: "+error.getMessage()));return;}
            JsonArray list=new JsonArray();
            for(Suggestion s:suggestions.getList()) {
                JsonObject o=Bridge.obj("text",s.getText(),"applied","/"+s.apply(input));
                if(s.getTooltip()!=null)o.addProperty("tooltip",s.getTooltip().getString());
                list.add(o);
            }
            JsonObject o=Bridge.obj("ok",true,"tick",tick,"text",text,"start",suggestions.getRange().getStart()+1,"end",suggestions.getRange().getEnd()+1);
            o.add("suggestions",list);
            result.complete(o);
        }));
    }

    static void player(Minecraft mc,JsonObject player) {
        var p=mc.player;
        player.addProperty("food",p.getFoodData().getFoodLevel());
        player.addProperty("saturation",p.getFoodData().getSaturationLevel());
        player.addProperty("air",p.getAirSupply());
        player.addProperty("armor",p.getArmorValue());
        player.addProperty("xpLevel",p.experienceLevel);
        player.addProperty("xpProgress",p.experienceProgress);
        player.addProperty("gameMode",mc.gameMode.getPlayerMode().getName());
        player.addProperty("dimension",p.level().dimension().identifier().toString());
        player.addProperty("flying",p.getAbilities().flying);
        player.addProperty("gliding",p.isFallFlying());
        player.addProperty("swimming",p.isSwimming());
        player.addProperty("dead",p.isDeadOrDying());
        Entity vehicle=p.getVehicle();
        player.addProperty("vehicle",vehicle==null?null:BuiltInRegistries.ENTITY_TYPE.getKey(vehicle.getType()).toString());
        player.add("mainHand",Bridge.item(p.getMainHandItem()));
        player.add("offHand",Bridge.item(p.getOffhandItem()));
        JsonArray effects=new JsonArray();
        for(var e:p.getActiveEffects())effects.add(Bridge.obj("effect",BuiltInRegistries.MOB_EFFECT.getKey(e.getEffect().value()).toString(),"amplifier",e.getAmplifier(),"durationTicks",e.isInfiniteDuration()?-1:e.getDuration()));
        player.add("effects",effects);
    }

    static JsonObject target(Minecraft mc) {
        HitResult hit=mc.hitResult;
        if(hit instanceof BlockHitResult block&&hit.getType()==HitResult.Type.BLOCK) {
            var pos=block.getBlockPos();
            return Bridge.obj("type","block","block",BuiltInRegistries.BLOCK.getKey(mc.level.getBlockState(pos).getBlock()).toString(),"x",pos.getX(),"y",pos.getY(),"z",pos.getZ(),"face",block.getDirection().getName());
        }
        if(hit instanceof EntityHitResult entity)return entity(mc,entity.getEntity());
        return Bridge.obj("type","miss");
    }

    private static JsonObject entity(Minecraft mc,Entity e) {
        return Bridge.obj("type","entity","entity",BuiltInRegistries.ENTITY_TYPE.getKey(e.getType()).toString(),"id",e.getId(),"uuid",e.getUUID().toString(),"name",e.getName().getString(),"customName",e.getCustomName()==null?null:e.getCustomName().getString(),"x",e.getX(),"y",e.getY(),"z",e.getZ(),"distance",(double)e.distanceTo(mc.player));
    }

    static JsonObject hud(Minecraft mc) {
        HudAccess hud=(HudAccess)mc.gui.hud;
        boolean titleShown=hud.bridgeTitleTime()>0&&hud.bridgeTitle()!=null;
        JsonObject o=Bridge.obj("hidden",mc.gui.hud.isHidden(),"debug",mc.debugEntries.isOverlayVisible(),
            "actionBar",hud.bridgeOverlayTime()>0&&hud.bridgeOverlay()!=null?hud.bridgeOverlay().getString():null,
            "title",titleShown?hud.bridgeTitle().getString():null,
            "subtitle",titleShown&&hud.bridgeSubtitle()!=null?hud.bridgeSubtitle().getString():null);
        JsonArray bars=new JsonArray();
        for(var bar:((BossAccess)mc.gui.hud.getBossOverlay()).bridgeEvents().values())bars.add(Bridge.obj("name",bar.getName().getString(),"progress",bar.getProgress(),"color",bar.getColor().getName()));
        o.add("bossBars",bars);
        return o;
    }

    static JsonObject scoreboard(Minecraft mc) {
        Scoreboard board=mc.level.getScoreboard();
        JsonObject o=new JsonObject();
        Objective sidebar=board.getDisplayObjective(DisplaySlot.SIDEBAR);
        if(sidebar==null)o.add("sidebar",JsonNull.INSTANCE);
        else {
            JsonArray lines=new JsonArray();
            // Same filter, order and cap as the sidebar the game draws.
            board.listPlayerScores(sidebar).stream().filter(s->!s.isHidden())
                .sorted(Comparator.comparing(PlayerScoreEntry::value).reversed().thenComparing(PlayerScoreEntry::owner,String.CASE_INSENSITIVE_ORDER)).limit(15)
                .forEach(s->lines.add(Bridge.obj("name",PlayerTeam.formatNameForTeam(board.getPlayersTeam(s.owner()),s.ownerName()).getString(),"score",s.value(),"scoreText",s.formatValue(sidebar.numberFormatOrDefault(StyledFormat.SIDEBAR_DEFAULT)).getString())));
            JsonObject side=Bridge.obj("objective",sidebar.getName(),"title",sidebar.getDisplayName().getString());
            side.add("lines",lines);
            o.add("sidebar",side);
        }
        for(var slot:new DisplaySlot[]{DisplaySlot.LIST,DisplaySlot.BELOW_NAME}) {
            Objective objective=board.getDisplayObjective(slot);
            o.add(slot==DisplaySlot.LIST?"list":"belowName",objective==null?JsonNull.INSTANCE:Bridge.obj("objective",objective.getName(),"title",objective.getDisplayName().getString()));
        }
        return o;
    }

    static JsonObject tabList(Minecraft mc) {
        TabAccess tab=(TabAccess)mc.gui.hud.getTabList();
        JsonObject o=Bridge.obj("header",tab.bridgeHeader()==null?null:tab.bridgeHeader().getString(),"footer",tab.bridgeFooter()==null?null:tab.bridgeFooter().getString());
        JsonArray players=new JsonArray();
        for(PlayerInfo info:mc.player.connection.getListedOnlinePlayers()) {
            if(players.size()>=80)break;
            players.add(Bridge.obj("name",info.getProfile().name(),"display",mc.gui.hud.getTabList().getNameForDisplay(info).getString(),"latency",info.getLatency(),"gameMode",info.getGameMode().getName()));
        }
        o.add("players",players);
        return o;
    }

    static JsonArray entities(Minecraft mc) {
        List<Entity> near=new ArrayList<>();
        for(Entity e:mc.level.entitiesForRendering())if(e!=mc.player&&e.distanceTo(mc.player)<=24)near.add(e);
        near.sort(Comparator.comparingDouble(e->e.distanceTo(mc.player)));
        JsonArray out=new JsonArray();
        for(Entity e:near.subList(0,Math.min(60,near.size()))) {JsonObject o=entity(mc,e);o.remove("type");out.add(o);}
        return out;
    }

    /** The tooltip a player reads when hovering the item: name, enchantments, lore and the rest, line by line. */
    static JsonArray tooltip(Minecraft mc,ItemStack item) {
        JsonArray lines=new JsonArray();
        for(Component line:Screen.getTooltipFromItem(mc,item))lines.add(line.getString());
        return lines;
    }
}
