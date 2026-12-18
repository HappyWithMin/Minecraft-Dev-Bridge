package local.mcbridge.mixin;

import com.mojang.blaze3d.platform.Window;
import org.lwjgl.sdl.SDLVideo;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(Window.class)
abstract class WindowMixin {
    // Minecraft.isWindowActive() 和直接查询 Window 的模组共享逻辑焦点。真实焦点由 SDL 标志独立检查。
    @Inject(method = "isFocused", at = @At("HEAD"), cancellable = true)
    private void bridgeVirtualFocus(CallbackInfoReturnable<Boolean> cir) {
        if (Boolean.getBoolean("mcbridge.dedicated")) cir.setReturnValue(true);
    }

    @Inject(method = {"updateWindowMouseGrab", "setFullscreen", "selectCursor"}, at = @At("HEAD"), cancellable = true)
    private void bridgeNoDesktopChanges(CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ci.cancel();
    }

    // 26.4 explicitly shows the window after renderer initialization.
    @Inject(method = "show", at = @At("HEAD"), cancellable = true, require = 0)
    private void bridgeKeepHidden(CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) ci.cancel();
    }

    @ModifyArg(method = "createWindow", at = @At(value = "INVOKE", target = "Lcom/mojang/renderpearl/api/device/GpuBackend;createWindow(Ljava/lang/String;IIJ)J"), index = 3)
    private long bridgeWindowFlags(long flags) {
        return Boolean.getBoolean("mcbridge.dedicated")
            ? (flags & ~SDLVideo.SDL_WINDOW_FULLSCREEN) | SDLVideo.SDL_WINDOW_HIDDEN | SDLVideo.SDL_WINDOW_NOT_FOCUSABLE : flags;
    }
}
