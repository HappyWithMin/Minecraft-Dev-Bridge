package local.mcbridge;

import com.google.gson.*;
import net.minecraft.client.Minecraft;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.shapes.CollisionContext;
import java.util.*;
import static local.mcbridge.Bridge.*;

/** Read collision tops only. A clear standing volume is not a reachability test. */
final class Terrain {
    private record Surface(double x,double y,double z,String block,double distance) {}
    private Terrain() {}

    static JsonObject scan(Minecraft mc,JsonObject request) {
        if(mc.player==null||mc.level==null)throw new IllegalStateException("Client is not in a world");
        int radius=request.has("radius")?integer(request,"radius",1,8):4;
        int vertical=request.has("vertical")?integer(request,"vertical",1,6):3;
        int limit=request.has("limit")?integer(request,"limit",1,160):64;
        var p=mc.player;
        var origin=p.blockPosition();
        var context=CollisionContext.of(p);
        var candidates=new ArrayList<Surface>();
        int unloaded=0;
        for(int dx=-radius;dx<=radius;dx++)for(int dz=-radius;dz<=radius;dz++) {
            var column=origin.offset(dx,0,dz);
            if(!mc.level.getChunkSource().hasChunk(column.getX()>>4,column.getZ()>>4)){unloaded++;continue;}
            for(int dy=-vertical-1;dy<=vertical;dy++) {
                var pos=column.offset(0,dy,0);
                var state=mc.level.getBlockState(pos);
                if(state.isAir())continue;
                var shape=state.getCollisionShape(mc.level,pos,context);
                if(shape.isEmpty())continue;
                if(mc.level.getBlockState(pos.above()).isCollisionShapeFullBlock(mc.level,pos.above())
                    &&shape.max(net.minecraft.core.Direction.Axis.Y)>=1)continue;
                for(var box:shape.toAabbs()) {
                    double x=pos.getX()+(box.minX+box.maxX)/2, y=pos.getY()+box.maxY;
                    double z=pos.getZ()+(box.minZ+box.maxZ)/2;
                    if(Math.abs(y-p.getY())>vertical+.001)continue;
                    double distance=Math.hypot(Math.hypot(x-p.getX(),z-p.getZ()),y-p.getY());
                    candidates.add(new Surface(x,y,z,BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString(),distance));
                }
            }
        }
        candidates.sort(Comparator.comparingDouble(Surface::distance));
        JsonArray result=new JsonArray();
        for(var s:candidates.subList(0,Math.min(limit,candidates.size()))) {
            AABB body=new AABB(s.x-.3,s.y+.00001,s.z-.3,s.x+.3,s.y+1.8,s.z+.3);
            boolean clear=!mc.level.getBlockCollisions(p,body).iterator().hasNext();
            result.add(obj("x",s.x,"y",s.y,"z",s.z,"block",s.block,"clear",clear));
        }
        return obj("ok",true,"origin",obj("x",p.getX(),"y",p.getY(),"z",p.getZ()),"unloadedColumns",unloaded,
            "truncated",candidates.size()>limit,"surfaces",result);
    }
}
