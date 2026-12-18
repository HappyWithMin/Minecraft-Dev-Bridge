package local.mcbridge;

import java.util.Optional;
import java.util.function.BiConsumer;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.Style;
import com.mojang.brigadier.suggestion.Suggestions;
import java.util.concurrent.CompletableFuture;
import net.minecraft.client.multiplayer.ClientPacketListener;

import com.google.gson.JsonArray;
import net.minecraft.client.gui.components.inventory.SlotGroup;
import net.minecraft.client.gui.screens.inventory.AbstractContainerScreen;
import net.minecraft.client.input.KeyEvent;

final class InputCompat {
    static void forEachStyled(Component component, BiConsumer<Style, String> consumer) {
        component.visitUnbounded((style, text) -> {consumer.accept(style, text); return Optional.empty();}, Style.EMPTY);
    }

    static KeyEvent event(int scan, int key, int mods, boolean repeat) {
        return new KeyEvent(scan, key, mods, repeat);
    }

    static void positions(AbstractContainerScreen<?> screen, JsonArray slots) {
        for (var child : screen.children()) if (child instanceof SlotGroup group) {
            for (var widget : group.children()) {
                int i = widget.slot().index;
                if (i < 0 || i >= slots.size() || !widget.slot().isActive()) continue;
                var info = slots.get(i).getAsJsonObject();
                info.addProperty("x", widget.getX() + widget.getWidth() / 2);
                info.addProperty("y", widget.getY() + widget.getHeight() / 2);
            }
        }
    }

    static CompletableFuture<Suggestions> completions(ClientPacketListener connection, String command) {
        return connection.commandSuggestions().parse(command, connection.getSuggestionsProvider()).computeSuggestions(command.length());
    }
}
