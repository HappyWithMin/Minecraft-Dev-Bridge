package local.mcbridge.mixin;

import local.mcbridge.Bridge;

import net.minecraft.client.Minecraft;
import net.minecraft.client.MouseHandler;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Minecraft.class)
abstract class ClientMixin {
    @Inject(method = "tick", at = @At("HEAD"))
    private void bridgeTick(CallbackInfo ci) { Bridge.tick(); }
    @Inject(method = "renderFrame", at = @At("RETURN"))
    private void bridgeFrame(boolean tick, CallbackInfo ci) { Bridge.frame(); }
    @Inject(method = "close", at = @At("HEAD"))
    private void bridgeClose(CallbackInfo ci) { Bridge.close(); }

    /**
     * Vanilla keeps mining only while the attack key is down and the mouse is grabbed. The hidden window never grabs
     * the mouse, so without this every tick ended with an abort packet no real player sends.
     */
    @Redirect(method = "handleKeybinds", at = @At(value = "INVOKE", target = "Lnet/minecraft/client/MouseHandler;isMouseGrabbed()Z"))
    private boolean bridgeHeldAttack(MouseHandler mouse) { return mouse.isMouseGrabbed() || Bridge.attackHeld(); }
}
