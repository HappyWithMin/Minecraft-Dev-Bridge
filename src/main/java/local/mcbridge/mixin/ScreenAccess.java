package local.mcbridge.mixin;

import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.network.chat.ClickEvent;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Invoker;

@Mixin(Screen.class)
public interface ScreenAccess {
    @Invoker("defaultHandleGameClickEvent")
    static void bridgeHandleGameClickEvent(ClickEvent event, Minecraft minecraft, Screen screen) { throw new AssertionError(); }
}
