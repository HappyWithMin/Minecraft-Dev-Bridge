package local.mcbridge.mixin;

import net.minecraft.client.KeyMapping;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

@Mixin(KeyMapping.class)
public interface KeyMappingAccess {
    @Accessor("clickCount") int bridgeClickCount();
    @Accessor("clickCount") void bridgeSetClickCount(int count);
}
