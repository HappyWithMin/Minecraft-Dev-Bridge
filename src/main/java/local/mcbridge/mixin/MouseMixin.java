package local.mcbridge.mixin;

import local.mcbridge.Bridge;
import com.mojang.blaze3d.Blaze3D;
import net.minecraft.client.MouseHandler;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(MouseHandler.class)
abstract class MouseMixin {
    @Shadow private double accumulatedDX;
    @Shadow private double accumulatedDY;
    @Shadow private double lastHandleMovementTime;
    @Shadow protected abstract void turnPlayer(double mouseDeltaTime);

    /** The hidden window never has a grabbed mouse, so vanilla would discard movement; run its turn code directly. */
    @Inject(method = "handleAccumulatedMovement", at = @At("HEAD"))
    private void bridgeTurn(CallbackInfo ci) {
        double[] counts = Bridge.mouseCounts();
        if (counts == null) return;
        accumulatedDX = counts[0];
        accumulatedDY = counts[1];
        turnPlayer(Blaze3D.getTime() - lastHandleMovementTime);
        accumulatedDX = accumulatedDY = 0;
    }

    @Shadow private boolean ignoreFirstMove;

    @Inject(method = "resyncMousePosition", at = @At("HEAD"), cancellable = true)
    private void bridgeNoDesktopPosition(CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ci.cancel();
    }

    // 没有系统指针回中事件，第一段移动也是有效输入。
    @Inject(method = "onMove", at = @At("HEAD"))
    private void bridgeKeepFirstMove(CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ignoreFirstMove = false;
    }
}
