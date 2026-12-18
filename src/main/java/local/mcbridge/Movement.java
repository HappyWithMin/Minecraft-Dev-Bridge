package local.mcbridge;

import com.google.gson.*;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import static local.mcbridge.Bridge.*;

/** Driven only at Minecraft.tick HEAD. Each recorded sample follows one consumed input tick. */
final class Movement {
    private static final Set<String> ACTIONS=Set.of("forward","back","left","right","sprint","jump","sneak");
    private static Movement active;
    private final LocalPlayer player;
    private final Object level;
    private final CompletableFuture<JsonObject> future;
    private final long deadline, start;
    private final int maxTicks;
    private final double maxFall;
    private final boolean route;
    private final List<Step> plan=new ArrayList<>();
    private final JsonArray trace=new JsonArray(),events=new JsonArray();
    private int index,elapsed,stepTicks,stable,runup;
    private double originYaw,originPitch,baseY,prevX,prevY,prevZ;
    private boolean grounded,airborne,touchedDown;
    private List<String> held=List.of();
    private record Step(int ticks,List<String> keys,Double yaw,Double pitch,String turn,String until,
                        String mode,double x,double y,double z,double radius,int runup) {}

    private Movement(Minecraft mc,long tick,boolean route,JsonObject input,CompletableFuture<JsonObject> future,long deadline) {
        this.player=mc.player;
        this.level=mc.level;
        this.future=future;
        this.start=tick;
        this.deadline=Math.min(deadline,System.nanoTime()+10_000_000_000L);
        this.route=route;
        maxTicks=input.has("maxTicks")?integer(input,"maxTicks",4,180):180;
        maxFall=input.has("maxFall")?number(input,"maxFall",.5,20):3;
        var list=input.getAsJsonArray(route?"targets":"segments");
        if(list==null||list.isEmpty()||list.size()>(route?12:64))throw new IllegalArgumentException("Invalid plan size");
        int total=0;
        for(var value:list) {
            var s=value.getAsJsonObject();
            if(route) {
                String mode=string(s,"mode");
                if(!Set.of("walk","jump","sprintJump").contains(mode))throw new IllegalArgumentException("Invalid movement mode");
                int ticks=s.has("timeoutTicks")?integer(s,"timeoutTicks",4,100):60;
                int runup=s.has("runupTicks")?integer(s,"runupTicks",0,16):-1;
                if(runup>=ticks||runup>0&&mode.equals("walk"))throw new IllegalArgumentException("Invalid runup");
                plan.add(new Step(ticks,List.of(),null,null,null,null,mode,number(s,"x",-3e7,3e7),
                    number(s,"y",-2048,2048),number(s,"z",-3e7,3e7),s.has("radius")?number(s,"radius",.08,.8):.35,runup));
            } else {
                int ticks=integer(s,"ticks",1,180);
                if((total+=ticks)>180)throw new IllegalArgumentException("Plan exceeds 180 ticks");
                var keys=new ArrayList<String>();
                for(var key:s.getAsJsonArray("keys")) {
                    String k=key.getAsString();
                    if(!ACTIONS.contains(k)||keys.contains(k))throw new IllegalArgumentException("Invalid movement key");
                    keys.add(k);
                }
                String turn=s.has("turn")?string(s,"turn"):"instant", until=s.has("until")?string(s,"until"):"";
                if(!Set.of("instant","linear","smooth").contains(turn)||!Set.of("","landed","airborne","collision").contains(until))
                    throw new IllegalArgumentException("Invalid movement condition");
                plan.add(new Step(ticks,keys,s.has("yaw")?number(s,"yaw",-36000,36000):null,
                    s.has("pitch")?number(s,"pitch",-90,90):null,turn,until,null,0,0,0,0,0));
            }
        }
        reset();
        remember();
        trace.add(sample(tick));
    }

    static boolean active(){return active!=null;}
    static JsonObject status(){
        if(active==null)return obj("active",false);
        return obj("active",true,"tick",active.elapsed,"step",active.index,"stepTick",active.stepTicks,
                   "keys",active.held,"route",active.route);
    }
    static void start(Minecraft mc,long tick,String op,JsonObject r,CompletableFuture<JsonObject> result,long deadline) {
        if(active!=null||VirtualInput.busy())throw new IllegalStateException("Input busy; release keys before movement");
        if(mc.player==null||mc.level==null||mc.gui.screen()!=null||mc.gui.overlay()!=null||!mc.mouseHandler.isMouseGrabbed())
            throw new IllegalStateException("Movement requires an active world without a screen or overlay");
        boolean route=op.equals("parkour");
        if(route&&!mc.player.onGround())throw new IllegalStateException("Wait for player.onGround before parkour");
        Movement job=new Movement(mc,tick,route,r,result,deadline);
        active=job;
        try {job.drive(mc);} catch(RuntimeException ex){cancel(mc,"INPUT_ERROR",ex.getMessage());}
    }
    static void tick(Minecraft mc,long tick) {
        Movement job=active;
        if(job==null)return;
        try {job.advance(mc,tick);}
        catch(RuntimeException ex){cancel(mc,"INPUT_ERROR",ex.getMessage());}
    }
    static void cancel(Minecraft mc,String code,String message) {
        if(active!=null)active.finish(mc,code,message);
    }

    private void reset() {
        originYaw=player.getYRot();originPitch=player.getXRot();
        if(route||index==0)baseY=player.getY();
        stepTicks=0;stable=0;airborne=!player.onGround();touchedDown=false;
    }
    private void remember() {
        prevX=player.getX();prevY=player.getY();prevZ=player.getZ();grounded=player.onGround();
    }
    private JsonObject sample(long tick) {
        var v=player.getDeltaMovement();
        return obj("tick",tick,"step",index,"keys",held,"x",player.getX(),"y",player.getY(),"z",player.getZ(),
            "vx",v.x,"vy",v.y,"vz",v.z,"yaw",player.getYRot(),"pitch",player.getXRot(),
            "ground",player.onGround(),"sprint",player.isSprinting(),"sneak",player.isShiftKeyDown(),
            "collision",player.horizontalCollision);
    }
    private void event(String kind) {
        events.add(obj("tick",elapsed,"step",index,"event",kind,"x",player.getX(),"y",player.getY(),"z",player.getZ()));
    }
    private void advance(Minecraft mc,long tick) {
        if(future.isDone()||System.nanoTime()>deadline){finish(mc,"MOTION_TIMEOUT","Movement real-time deadline");return;}
        if(mc.player!=player||mc.level!=level||mc.gui.screen()!=null||mc.gui.overlay()!=null||!player.isAlive()||
           !mc.mouseHandler.isMouseGrabbed()){finish(mc,"CONTEXT_CHANGED","World, screen or player changed");return;}
        elapsed++;stepTicks++;
        trace.add(sample(tick));
        if(Math.hypot(player.getX()-prevX,player.getZ()-prevZ)>1.5||Math.abs(player.getY()-prevY)>2.5) {
            finish(mc,"POSITION_CHANGED","Discontinuous player position");return;
        }
        if(player.getY()<baseY-maxFall){finish(mc,"FALL_LIMIT","Player below permitted drop");return;}
        if(grounded&&!player.onGround())event("airborne");
        if(!grounded&&player.onGround())event("landed");
        if(!player.onGround())airborne=true;
        Step s=plan.get(index);
        boolean done;
        if(route) {
            boolean jump=!s.mode.equals("walk");
            if(jump&&stepTicks<=runup&&!player.onGround()){finish(mc,"EARLY_FALL","Left the ground before jump");return;}
            if(jump&&!airborne&&stepTicks>=runup+2){finish(mc,"NO_TAKEOFF","Jump did not leave the ground");return;}
            double distance=Math.hypot(s.x-player.getX(),s.z-player.getZ());
            boolean near=distance<=s.radius&&Math.abs(player.getY()-s.y)<.065;
            if(jump&&!touchedDown&&airborne&&player.onGround()){
                if(!near){finish(mc,"MISSED_LANDING","Missed landing by "+Math.round(distance*1000)/1000.0+" horizontal blocks");return;}
                touchedDown=true;
            }
            if(jump&&touchedDown&&!player.onGround()){finish(mc,"UNSTABLE_LANDING","Lost footing after touchdown");return;}
            var v=player.getDeltaMovement();
            boolean stopped=Math.hypot(v.x,v.z)<.012&&Math.hypot(s.x-player.getX()-2.2*v.x,s.z-player.getZ()-2.2*v.z)<=s.radius;
            stable=player.onGround()&&near&&(!jump||touchedDown)&&stopped?stable+1:0;
            done=stable>=2;
            if(done)event("reached");
        } else {
            done=switch(s.until) {
                case "landed" -> airborne&&player.onGround();
                case "airborne" -> !player.onGround();
                case "collision" -> player.horizontalCollision;
                default -> stepTicks>=s.ticks;
            };
        }
        remember();
        if(done) {
            index++;
            if(index==plan.size()){finish(mc,null,null);return;}
            reset();
        } else if(stepTicks>=s.ticks) { finish(mc,"STEP_TIMEOUT","Movement condition not reached at step "+index);return; }
        if(elapsed>=maxTicks){finish(mc,"TICK_LIMIT","Movement tick budget exhausted");return;}
        drive(mc);
    }

    private void drive(Minecraft mc) {
        Step s=plan.get(index);
        if(!route) {
            double t=s.turn.equals("instant")?1:(stepTicks+1)/(double)s.ticks;
            boolean smooth=s.turn.equals("smooth");
            if(s.yaw!=null)player.setYRot((float)Steering.interpolate(originYaw,s.yaw,t,smooth,true));
            if(s.pitch!=null)player.setXRot((float)Steering.interpolate(originPitch,s.pitch,t,smooth,false));
            held=s.keys;
        } else {
            double dx=s.x-player.getX(),dz=s.z-player.getZ();
            boolean sprint=s.mode.equals("sprintJump");
            if(stepTicks==0) {
                double distance=Math.hypot(dx,dz);
                runup=s.runup;
                if(!s.mode.equals("walk")&&runup<0) {
                    var v=player.getDeltaMovement();
                    runup=Steering.runup(distance,s.y-player.getY(),(dx*v.x+dz*v.z)/Math.max(.001,distance),sprint,s.radius);
                    if(runup<0){finish(mc,"OUT_OF_REACH","Cannot estimate a reachable jump; check target or supply runupTicks");return;}
                }
                if(distance>.001)player.setYRot(Steering.face(dx,dz));
            }
            if(!s.mode.equals("walk")&&stepTicks<=runup) {
                var actions=new ArrayList<String>();
                actions.add("forward");
                if(sprint)actions.add("sprint");
                if(stepTicks==runup)actions.add("jump");
                held=actions;
            } else {
                var v=player.getDeltaMovement();
                var next=Steering.correct(dx,dz,v.x,v.z,player.getY()-s.y,v.y,player.onGround(),
                    player.getYRot(),sprint&&!player.onGround(),s.radius);
                held=next.keys();
            }
        }
        VirtualInput.movement(mc,held);
    }

    private void finish(Minecraft mc,String code,String message) {
        active=null;
        try {Bridge.releaseKeys(mc);}
        catch(RuntimeException ex){code="RELEASE_FAILED";message=ex.getMessage();}
        var report=obj("ok",true,"passed",code==null,"startTick",start,"ticks",elapsed,"completed",index,
            "events",events,"initial",trace.get(0),"last",trace.get(trace.size()-1),"trace",trace);
        if(code!=null) {
            report.addProperty("error",message);
            report.addProperty("failedStep",index);
            report.add("failure",obj("code",code,"message",message,"hint","检查逐刻轨迹、脚底坐标、碰撞和实际起跳速度。"));
        }
        future.complete(report);
    }
}
