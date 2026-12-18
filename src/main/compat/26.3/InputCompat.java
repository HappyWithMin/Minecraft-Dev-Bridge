package local.mcbridge;

import com.mojang.brigadier.StringReader;
import java.util.Optional;
import java.util.function.BiConsumer;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.Style;
import com.mojang.brigadier.suggestion.Suggestions;
import java.util.concurrent.CompletableFuture;
import net.minecraft.client.multiplayer.ClientPacketListener;

import com.google.gson.JsonArray;
import local.mcbridge.mixin.ContainerAccess;
import net.minecraft.client.gui.screens.inventory.AbstractContainerScreen;
import net.minecraft.client.input.KeyEvent;

final class InputCompat {
    static void forEachStyled(Component component, BiConsumer<Style, String> consumer) {
        component.visit((style, text) -> {consumer.accept(style, text); return Optional.empty();}, Style.EMPTY);
    }

    static KeyEvent event(int scan, int key, int mods, boolean repeat) {
        // 26.3 的 repeat 仅由 KeyboardHandler 的 action=-1 表示。
        return new KeyEvent(scan, key, mods);
    }

    static void positions(AbstractContainerScreen<?> screen, JsonArray slots) {
        var origin = (ContainerAccess)screen;
        for (var slot : screen.getMenu().slots) {
            if (slot.index < 0 || slot.index >= slots.size() || !slot.isActive()) continue;
            var info = slots.get(slot.index).getAsJsonObject();
            info.addProperty("x", origin.bridgeLeft() + slot.x + 8);
            info.addProperty("y", origin.bridgeTop() + slot.y + 8);
        }
    }

    static CompletableFuture<Suggestions> completions(ClientPacketListener connection, String command) {
        var parse = connection.getCommands().parse(new StringReader(command), connection.getSuggestionsProvider());
        return connection.getCommands().getCompletionSuggestions(parse, command.length());
    }
}
