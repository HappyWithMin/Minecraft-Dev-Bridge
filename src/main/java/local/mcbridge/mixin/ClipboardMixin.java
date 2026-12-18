package local.mcbridge.mixin;

import com.mojang.blaze3d.platform.ClipboardManager;
import org.spongepowered.asm.mixin.Mixin;
import local.mcbridge.VirtualInput;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(ClipboardManager.class)
abstract class ClipboardMixin {
    @Inject(method = "getClipboard", at = @At("HEAD"), cancellable = true)
    private void bridgeRead(CallbackInfoReturnable<String> cir) {
        if (Boolean.getBoolean("mcbridge.dedicated")) cir.setReturnValue(VirtualInput.clipboard());
    }

    @Inject(method = "setClipboard", at = @At("HEAD"), cancellable = true)
    private void bridgeWrite(String value, CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) {
            VirtualInput.clipboard(value);
            ci.cancel();
        }
    }
}
