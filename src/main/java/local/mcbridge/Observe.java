package local.mcbridge;

import com.google.gson.*;
import com.mojang.brigadier.suggestion.Suggestion;
import local.mcbridge.mixin.BossAccess;
import local.mcbridge.mixin.HudAccess;
import local.mcbridge.mixin.TabAccess;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.multiplayer.PlayerInfo;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.numbers.StyledFormat;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.scores.DisplaySlot;
import net.minecraft.world.scores.Objective;
import net.minecraft.world.scores.PlayerScoreEntry;
import net.minecraft.world.scores.PlayerTeam;
import net.minecraft.world.scores.Scoreboard;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;


/** Read-only observations adapted from HappyWithMin/Minecraft-Dev-Bridge (MIT). */
public final class Observe {
    private Observe() {}
    public static void record(String type,Component component) {
        if (Bridge.enabled()&&component!=null) Bridge.recordEvent(type,component);
    }

    static void complete(Minecraft mc,JsonObject r,CompletableFuture<JsonObject> result,long tick) {
        if(mc.player==null)throw new IllegalStateException("Client is not in a world");
        String text=r.get("text").getAsString();
        if(text.length()>256||text.contains("\n"))throw new IllegalArgumentException("text must be one line of at most 256 characters");
        boolean command=text.startsWith("/");
        String input=command?text.substring(1):text;
        if(!command)throw new IllegalArgumentException("Completions are requested for commands; start the text with /");
        var connection=mc.player.connection;
        // Plugin completions are answered by the server; do not wait for a reply that never comes.
        InputCompat.completions(connection,input).orTimeout(5,TimeUnit.SECONDS).whenComplete((suggestions,error)->mc.execute(()->{
            if(error!=null) {result.completeExceptionally(new IllegalStateException(error instanceof TimeoutException?"The server did not answer the completion request within 5 seconds":"Completion failed: "+error.getMessage()));return;}
            if(result.isDone())return;
            if(mc.player==null||mc.player.connection!=connection){result.completeExceptionally(new IllegalStateException("Connection changed"));return;}
            JsonArray list=new JsonArray();
            int limit=r.has("limit")?Bridge.integer(r,"limit",1,80):16;
            for(Suggestion s:suggestions.getList()) {
                if(list.size()>=limit)break;
                JsonObject o=Bridge.obj("text",s.getText(),"applied","/"+s.apply(input));
                if(s.getTooltip()!=null)o.addProperty("tooltip",s.getTooltip().getString());
                list.add(o);
            }
            JsonObject o=Bridge.obj("ok",true,"tick",tick,"text",text,"start",suggestions.getRange().getStart()+1,"end",suggestions.getRange().getEnd()+1);
            o.addProperty("total",suggestions.getList().size());o.addProperty("truncated",list.size()<suggestions.getList().size());o.add("suggestions",list);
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
        if(mc.gameMode!=null)player.addProperty("gameMode",mc.gameMode.getPlayerMode().getName());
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
