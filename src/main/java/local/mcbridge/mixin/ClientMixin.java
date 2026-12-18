package local.mcbridge.mixin;

import local.mcbridge.Bridge;
import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.ModifyArgs;
import org.spongepowered.asm.mixin.injection.invoke.arg.Args;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Minecraft.class)
abstract class ClientMixin {
    // Respect the one-launch framebuffer request even when options.txt overrides the CLI.
    @ModifyArgs(method = "<init>", at = @At(value = "INVOKE", target = "Lcom/mojang/blaze3d/platform/DisplayData;withSize(II)Lcom/mojang/blaze3d/platform/DisplayData;"), require = 0)
    private static void bridgeInitialSize(Args args) {
        if(!Boolean.getBoolean("mcbridge.dedicated"))return;
        int w=Integer.getInteger("mcbridge.width",0),h=Integer.getInteger("mcbridge.height",0);
        if(w>=640&&w<=3840&&h>=360&&h<=2160) {
            args.set(0,w);
            args.set(1,h);
        }
    }

    @Inject(method = "tick", at = @At("HEAD"))
    private void bridgeTick(CallbackInfo ci) { Bridge.tick(); }

    @Inject(method = "renderFrame", at = @At("RETURN"))
    private void bridgeFrame(boolean tick, CallbackInfo ci) { Bridge.frame(); }

    @Inject(method = "toggleFullscreen", at = @At("HEAD"), cancellable = true)
    private void bridgeNoFullscreen(CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ci.cancel();
    }

    @Inject(method = "close", at = @At("HEAD"))
    private void bridgeClose(CallbackInfo ci) { Bridge.close(); }
}
