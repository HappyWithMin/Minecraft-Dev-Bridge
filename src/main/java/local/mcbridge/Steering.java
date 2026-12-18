package local.mcbridge;

import java.util.*;

/** Short-horizon steering using measured velocity, never writes position or velocity. */
final class Steering {
    private Steering() {}
    record Input(float yaw,List<String> keys) {}

    static double wrap(double angle) {
        angle%=360;
        return angle>=180?angle-360:angle< -180?angle+360:angle;
    }
    static double interpolate(double from,double to,double t,boolean smooth,boolean yaw) {
        double f=smooth?t*t*(3-2*t):t;
        return from+f*(yaw?wrap(to-from):to-from);
    }
    static float face(double dx,double dz) {
        return (float)Math.toDegrees(Math.atan2(-dx,dz));
    }
    static int flight(double height,double vy) {
        boolean cleared=height>=0;
        for(int n=1;n<=25;n++) {
            height+=vy;
            if(height>=0)cleared=true;
            if(height<=.001&&vy<0)return cleared?n:0;
            vy=(vy-.08)*.98;
        }
        return 25;
    }

    // Normal blocks, vanilla speed. Pick the shortest run that can reach the near side of the target.
    // Explicit runupTicks bypasses this estimate for unusual friction or effects.
    static int runup(double distance,double rise,double speed,boolean sprint,double tolerance) {
        int ticks=flight(-rise,.42);
        if(ticks==0)return -1;
        double ground=sprint?.1274:.098,air=sprint?.02548:.0196,travel=0;
        for(int run=0;run<=16;run++) {
            double step=speed+ground+(sprint?.2:0), reach=travel+step;
            step*=.546;
            for(int t=1;t<ticks;t++) {
                step+=air;reach+=step;step*=.91;
            }
            if(reach>=distance-Math.min(tolerance*.65,.18))return run;
            speed+=ground;travel+=speed;speed*=.546;
        }
        return -1;
    }

    // Estimate passive drift until touchdown. Recalculate every tick, including on deflection.
    static Input correct(double dx,double dz,double vx,double vz,double height,double vy,
                         boolean grounded,float yaw,boolean sprint,double radius) {
        // If passive stopping stays inside the target, do not alternate digital inputs.
        if(grounded&&Math.hypot(dx-2.20*vx,dz-2.20*vz)<Math.min(.135,radius*.85))
            return new Input(yaw,List.of());
        int steps=grounded?1:flight(height,vy);
        double drift=grounded?1.65:(1-Math.pow(.91,steps))/.09+.4*Math.pow(.91,steps);
        double ex=dx-drift*vx, ez=dz-drift*vz;
        double threshold=grounded?Math.min(.11,radius*.7):.0105*drift;
        if(Math.hypot(ex,ez)<threshold)return new Input(yaw,List.of());
        double direction=face(ex,ez);
        // The camera stays facing the route. Convert correction into local eight-way movement.
        int octant=Math.floorMod((int)Math.round(wrap(direction-yaw)/45),8);
        var keys=new ArrayList<String>(3);
        if(octant==7||octant<=1)keys.add("forward");
        if(octant>=3&&octant<=5)keys.add("back");
        if(octant>=1&&octant<=3)keys.add("right");
        if(octant>=5)keys.add("left");
        if(sprint&&keys.contains("forward"))keys.add("sprint");
        return new Input(yaw,keys);
    }
}
