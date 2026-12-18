package local.mcbridge;

import com.google.gson.*;
import java.util.*;

import java.time.Instant;
import local.mcbridge.mixin.ScreenAccess;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;

/** Bounded event history. Click handlers never survive a change of connection. */
final class Events {
    private static final int CAPACITY=500;
    private record Click(String text,ClickEvent event,String hover) {}
    private record Entry(long seq,long tick,String time,String type,String text,boolean clipped,List<Click> clicks) {}
    private static JsonObject view(Entry e) {
        JsonObject o=Bridge.obj("seq",e.seq,"tick",e.tick,"time",e.time,"type",e.type,"text",e.text,"clipped",e.clipped);
        if(!e.clicks.isEmpty()) {
            JsonArray clicks=new JsonArray();
            for(int i=0;i<e.clicks.size();i++) {
                Click c=e.clicks.get(i);
                JsonObject click=Bridge.obj("index",i,"text",c.text,"action",c.event.action().getSerializedName(),"value",clip(value(c.event)));
                if(c.hover!=null)click.addProperty("hover",c.hover);
                clicks.add(click);
            }
            o.add("clicks",clicks);
        }
        return o;
    }
    private final Deque<Entry> entries=new ArrayDeque<>();
    private long latest;
    private String session=UUID.randomUUID().toString();

    void reset() {
        entries.clear();
        session=UUID.randomUUID().toString();
    }
    long latest(){return latest;}
    private static String clip(String text) {
        int end=Math.min(1024,text.length());
        if(end>0&&Character.isHighSurrogate(text.charAt(end-1)))end--;
        return text.substring(0,end);
    }
    void add(long tick,String type,Component component) {
        List<Click> clicks=new ArrayList<>();
        InputCompat.forEachStyled(component,(style,text)->{
            ClickEvent click=style.getClickEvent();
            if(click!=null&&clicks.size()<16) {
                HoverEvent hover=style.getHoverEvent();
                clicks.add(new Click(clip(text),click,hover instanceof HoverEvent.ShowText show?clip(show.value().getString()):null));
            }
        });
        if(entries.size()>=CAPACITY)entries.removeFirst();
        String full=component.getString(),text=clip(full);
        entries.addLast(new Entry(++latest,tick,Instant.now().toString(),type,text,text.length()<full.length(),clicks));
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
    JsonObject clickText(Minecraft mc,JsonObject r,long tick) {
        long seq=(long)Bridge.number(r,"seq",1,Long.MAX_VALUE);
        int index=r.has("index")?Bridge.integer(r,"index",0,15):0;
        if(r.has("session")&&!session.equals(r.get("session").getAsString()))throw new IllegalStateException("Event session changed; read mc_events again");
        Entry event=null;
        for(Entry e:entries)if(e.seq==seq)event=e;
        if(event==null)throw new IllegalArgumentException("No such event (it may have left the 500-entry buffer); read mc_events again");
        if(index>=event.clicks.size())throw new IllegalArgumentException("That event has "+event.clicks.size()+" clickable part(s)");
        ClickEvent click=event.clicks.get(index).event;
        String action=click.action().getSerializedName();
        // Opening links and files or touching the clipboard would act on the real desktop; report them instead.
        if(click instanceof ClickEvent.OpenUrl||click instanceof ClickEvent.OpenFile||click instanceof ClickEvent.CopyToClipboard)
            return Bridge.obj("ok",true,"tick",tick,"action",action,"value",value(click),"performed",false,"reason","Not performed outside the game; the value is returned instead");
        if(click instanceof ClickEvent.SuggestCommand)
            return Bridge.obj("ok",true,"tick",tick,"action",action,"value",value(click),"performed",false,"reason","A suggestion only fills the chat box; send it with mc_chat or mc_client_command if the player would");
        if(!(click instanceof ClickEvent.RunCommand || click instanceof ClickEvent.Custom || click instanceof ClickEvent.ShowDialog))
            return Bridge.obj("ok",true,"tick",tick,"action",action,"value",clip(value(click)),"performed",false,"reason","Unsupported game action");
        ScreenAccess.bridgeHandleGameClickEvent(click,mc,mc.gui.screen());
        Screen now=mc.gui.screen();
        return Bridge.obj("ok",true,"tick",tick,"action",action,"value",value(click),"performed",true,"screen",now==null?null:now.getClass().getName());
    }

    JsonObject read(JsonObject request) {
        int limit=request.has("limit")?Bridge.integer(request,"limit",1,200):50;
        boolean forward=request.has("since");
        long since=forward?request.get("since").getAsLong():0;
        String contains=request.has("contains")?request.get("contains").getAsString():"";
        Set<String> types=new HashSet<>();
        if(request.has("types"))for(JsonElement t:request.getAsJsonArray("types"))types.add(t.getAsString());
        long oldest=entries.isEmpty()?latest+1:entries.getFirst().seq;
        boolean lost=forward&&(since<oldest-1||since>latest);
        List<Entry> matches=new ArrayList<>();
        for(Entry e:entries)if(e.seq>since&&(types.isEmpty()||types.contains(e.type))&&e.text.contains(contains))matches.add(e);
        int first=forward?0:Math.max(0,matches.size()-limit);
        List<Entry> page=matches.subList(first,Math.min(matches.size(),first+limit));
        long next=forward&&matches.size()>limit?page.getLast().seq:latest;
        return Bridge.obj("ok",true,"session",session,"latest",latest,"oldest",oldest,"next",next,
            "lost",lost,"truncated",matches.size()>limit,"events",page.stream().map(Events::view).toList());
    }
}
