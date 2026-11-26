package local.mcbridge.mixin;

import local.mcbridge.Observe;
import net.minecraft.client.gui.Hud;
import net.minecraft.network.chat.Component;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Hud.class)
abstract class HudMixin {
    @Inject(method = "setOverlayMessage", at = @At("HEAD"))
    private void bridgeActionBar(Component message, boolean animate, CallbackInfo ci) { Observe.record("actionbar", message); }
    @Inject(method = "setTitle", at = @At("HEAD"))
    private void bridgeTitle(Component title, CallbackInfo ci) { Observe.record("title", title); }
    @Inject(method = "setSubtitle", at = @At("HEAD"))
    private void bridgeSubtitle(Component subtitle, CallbackInfo ci) { Observe.record("subtitle", subtitle); }
}
