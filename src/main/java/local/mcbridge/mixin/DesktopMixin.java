package local.mcbridge.mixin;

import com.mojang.blaze3d.Blaze3D;
import java.net.URI;
import java.nio.file.Path;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** The hidden test client must never open a browser or a file manager on the real desktop, whatever gets clicked in it. */
@Mixin(Blaze3D.class)
abstract class DesktopMixin {
    @Inject(method = "openUri", at = @At("HEAD"), cancellable = true)
    private static void bridgeNoBrowser(URI uri, CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) { ci.cancel(); }
    }
    @Inject(method = "openPath", at = @At("HEAD"), cancellable = true)
    private static void bridgeNoFileManager(Path path, CallbackInfo ci) {
        if (Boolean.getBoolean("mcbridge.dedicated")) {
            System.out.println("[Minecraft Dev Bridge] blocked opening " +
                ("resourcepacks".equals(String.valueOf(path.getFileName())) ? "resourcepacks" : "local folder"));
            ci.cancel();
        }
    }
}
