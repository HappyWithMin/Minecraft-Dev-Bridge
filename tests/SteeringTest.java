package local.mcbridge;

import java.util.List;

public final class SteeringTest {
    static void check(boolean ok,String detail) {
        if(!ok)throw new AssertionError(detail);
    }
    public static void main(String[] args) {
        check(Steering.flight(0,.42)==12,"level landing");
        check(Steering.flight(-.5,.42)==10,"slab landing");
        check(Steering.flight(-2,.42)==0,"too high");
        check(Steering.runup(3,0,0,true,.35)==0,"standing sprint");
        check(Steering.runup(3,.5,0,true,.35)>0,"slab requires approach");
        check(Steering.runup(4,0,0,true,.35)>=3,"four blocks");
        check(Steering.runup(3,2,0,true,.35)==-1,"unreachable");
        check(Steering.interpolate(170,-170,.5,true,true)==180,"shortest turn");
        check(Steering.interpolate(-170,170,.5,true,true)==-180,"shortest reverse turn");
        var back=Steering.correct(0,.124,0,.23,0,0,true,0,false,.35);
        check(back.keys().equals(List.of("back")),"ground braking");
        // Measured final oscillation of a diagonal jump. Digital correction must stop here.
        var coast=Steering.correct(.00823,.02953,-.02427,-.02467,0,0,true,-44.533f,false,.35);
        check(coast.keys().isEmpty(),"coast when final drift is inside the landing zone");
        for(int i=0;i<8;i++){
            double yaw=Math.toRadians(i*45);
            var forward=Steering.correct(-Math.sin(yaw),Math.cos(yaw),0,0,0,0,true,i*45,false,.35);
            check(forward.keys().equals(List.of("forward")),"moving forward at "+i);
        }
    }
}
