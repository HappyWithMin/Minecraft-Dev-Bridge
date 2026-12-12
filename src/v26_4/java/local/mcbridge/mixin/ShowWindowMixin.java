package local.mcbridge.mixin;

import com.mojang.blaze3d.platform.Window;
import org.lwjgl.sdl.SDLVideo;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

/**
 * 26.4 shows the window explicitly once the game has started, which would put the hidden test client on the real
 * desktop. Only that call is skipped; the rest of Window.show (window sync, fullscreen state, framebuffer size) runs.
 */
@Mixin(Window.class)
abstract class ShowWindowMixin {
    @Redirect(method = "show", at = @At(value = "INVOKE", target = "Lorg/lwjgl/sdl/SDLVideo;SDL_ShowWindow(J)Z"))
    private boolean bridgeStayHidden(long window) {
        return Boolean.getBoolean("mcbridge.dedicated") || SDLVideo.SDL_ShowWindow(window);
    }
}
