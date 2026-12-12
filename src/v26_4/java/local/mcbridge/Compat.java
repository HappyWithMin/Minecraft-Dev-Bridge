package local.mcbridge;

import com.mojang.brigadier.suggestion.Suggestions;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;
import net.minecraft.client.gui.components.AbstractWidget;
import net.minecraft.client.input.KeyEvent;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.Style;

/** The few game APIs that differ between supported Minecraft versions; this copy is compiled for 26.4 only. */
final class Compat {
    static final String MINECRAFT = "26.4";

    private Compat() {}

    /** 26.4 key events say whether they are auto-repeats; the bridge only sends single presses. */
    static KeyEvent keyEvent(int scancode, int keycode, int modifiers) {
        return new KeyEvent(scancode, keycode, modifiers, false);
    }

    static boolean visible(AbstractWidget widget) {
        return widget.isVisible();
    }

    /** Every styled run of text in the component, in order. */
    static void forEachStyled(Component component, BiConsumer<Style, String> consumer) {
        component.visitUnbounded((style, text) -> {consumer.accept(style, text); return Optional.empty();}, Style.EMPTY);
    }

    /** Completions as the chat box computes them; 26.4 keeps the client command tree in a SuggestionBox. */
    static CompletableFuture<Suggestions> completions(ClientPacketListener connection, String command) {
        return connection.commandSuggestions().parse(command, connection.getSuggestionsProvider()).computeSuggestions(command.length());
    }
}
