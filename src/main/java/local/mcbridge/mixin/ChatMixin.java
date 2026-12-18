package local.mcbridge.mixin;

import local.mcbridge.Bridge;
import local.mcbridge.Observe;
import net.minecraft.client.multiplayer.chat.GuiMessageSource;
import net.minecraft.client.multiplayer.chat.GuiMessageTag;
import net.minecraft.network.chat.MessageSignature;
import net.minecraft.client.gui.components.ChatComponent;
import net.minecraft.network.chat.Component;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ChatComponent.class)
abstract class ChatMixin {
    @Inject(method = "addMessage", at = @At("HEAD"))
    private void bridgeEvent(Component text,MessageSignature signature,GuiMessageSource source,GuiMessageTag tag,CallbackInfo ci) {
        Observe.record(source==GuiMessageSource.PLAYER?"chat":source==GuiMessageSource.SYSTEM_SERVER?"system":"client",text);
    }

    @Inject(method = "addServerSystemMessage", at = @At("HEAD"))
    private void bridgeSystemMessage(Component text, CallbackInfo ci) {
        Bridge.systemMessage(text);
    }
}
