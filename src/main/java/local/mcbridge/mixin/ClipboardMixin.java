package local.mcbridge.mixin;

import net.minecraft.client.KeyboardHandler;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Copy and paste inside the test client use a private clipboard. Otherwise a paste would put the user's real
 * clipboard into a game text field (readable through status), and a copy would overwrite it.
 */
@Mixin(KeyboardHandler.class)
abstract class ClipboardMixin {
    @Unique private static String bridgeClipboard = "";

    @Inject(method = "getClipboard", at = @At("HEAD"), cancellable = true)
    private void bridgePaste(CallbackInfoReturnable<String> cir) {
        if (Boolean.getBoolean("mcbridge.dedicated")) cir.setReturnValue(bridgeClipboard);
    }
    @Inject(method = "setClipboard", at = @At("HEAD"), cancellable = true)
    private void bridgeCopy(String value, CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) { bridgeClipboard = value == null ? "" : value; ci.cancel(); }
    }
}
