package local.mcbridge.mixin;

import com.mojang.blaze3d.platform.InputConstants;
import local.mcbridge.VirtualInput;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(InputConstants.class)
abstract class InputMixin {
    @Inject(method = "isKeyDown", at = @At("HEAD"), cancellable = true)
    private static void bridgePoll(int code, CallbackInfoReturnable<Boolean> cir) {
        if (Boolean.getBoolean("mcbridge.dedicated")) cir.setReturnValue(VirtualInput.isDown(code));
    }

    // 保留 MouseHandler 内部状态，禁止向 SDL 请求相对模式或移动桌面指针。
    @Inject(method = {"grabMouse", "releaseMouse"}, at = @At("HEAD"), cancellable = true)
    private static void bridgeNoWarp(CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ci.cancel();
    }
}
