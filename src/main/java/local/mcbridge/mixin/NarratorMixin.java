package local.mcbridge.mixin;

import net.minecraft.client.GameNarrator;
import net.minecraft.client.NarratorStatus;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** The narrator speaks through the operating system, which would be heard on the real desktop. */
@Mixin(GameNarrator.class)
abstract class NarratorMixin {
    @Inject(method = "narrateMessage", at = @At("HEAD"), cancellable = true)
    private void bridgeSilent(String message, boolean interrupt, CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ci.cancel();
    }
    @Inject(method = "updateNarratorStatus", at = @At("HEAD"), cancellable = true)
    private void bridgeSilentStatus(NarratorStatus status, CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ci.cancel();
    }
}
