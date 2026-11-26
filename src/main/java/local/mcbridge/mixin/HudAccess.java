package local.mcbridge.mixin;

import net.minecraft.client.gui.Hud;
import net.minecraft.network.chat.Component;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

@Mixin(Hud.class)
public interface HudAccess {
    @Accessor("overlayMessageString") Component bridgeOverlay();
    @Accessor("overlayMessageTime") int bridgeOverlayTime();
    @Accessor("title") Component bridgeTitle();
    @Accessor("subtitle") Component bridgeSubtitle();
    @Accessor("titleTime") int bridgeTitleTime();
}
