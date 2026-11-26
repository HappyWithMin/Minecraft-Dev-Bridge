package local.mcbridge.mixin;

import com.mojang.blaze3d.platform.InputConstants;
import local.mcbridge.Bridge;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(InputConstants.class)
abstract class InputConstantsMixin {
    /** Vanilla reads Ctrl/Shift and debug chords from the physical keyboard, which never reaches the hidden window. */
    @Inject(method = "isKeyDown(I)Z", at = @At("HEAD"), cancellable = true)
    private static void bridgeKeyDown(int key, CallbackInfoReturnable<Boolean> cir) {
        if (Bridge.keyDown(key)) cir.setReturnValue(true);
    }
}
