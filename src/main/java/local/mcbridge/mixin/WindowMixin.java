package local.mcbridge.mixin;

import com.mojang.blaze3d.platform.Window;
import org.lwjgl.sdl.SDLVideo;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;
import org.spongepowered.asm.mixin.injection.ModifyVariable;

@Mixin(Window.class)
abstract class WindowMixin {
    @ModifyArg(method = "createWindow", at = @At(value = "INVOKE", target = "Lcom/mojang/renderpearl/api/device/GpuBackend;createWindow(Ljava/lang/String;IIJ)J"), index = 3)
    private long bridgeWindowFlags(long flags) {
        return Boolean.getBoolean("mcbridge.dedicated")
            ? flags | SDLVideo.SDL_WINDOW_HIDDEN | SDLVideo.SDL_WINDOW_NOT_FOCUSABLE : flags;
    }

    /** Fullscreen would put the hidden window on the real screen, so the request is dropped however it was made. */
    @ModifyVariable(method = "setFullscreen", at = @At("HEAD"), argsOnly = true)
    private boolean bridgeNoFullscreen(boolean fullscreen) {
        return fullscreen && !Boolean.getBoolean("mcbridge.dedicated");
    }
}
