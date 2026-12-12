package local.mcbridge;

import com.mojang.brigadier.StringReader;
import com.mojang.brigadier.suggestion.Suggestions;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;
import net.minecraft.client.gui.components.AbstractWidget;
import net.minecraft.client.input.KeyEvent;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.Style;

/** The few game APIs that differ between supported Minecraft versions; this copy is compiled for 26.3 only. */
final class Compat {
    static final String MINECRAFT = "26.3";

    private Compat() {}

    static KeyEvent keyEvent(int scancode, int keycode, int modifiers) {
        return new KeyEvent(scancode, keycode, modifiers);
    }

    static boolean visible(AbstractWidget widget) {
        return widget.visible;
    }

    /** Every styled run of text in the component, in order. */
    static void forEachStyled(Component component, BiConsumer<Style, String> consumer) {
        component.visit((style, text) -> {consumer.accept(style, text); return Optional.empty();}, Style.EMPTY);
    }

    /** Completions as the chat box computes them: the client's command tree, asking the server where it must. */
    static CompletableFuture<Suggestions> completions(ClientPacketListener connection, String command) {
        var parse = connection.getCommands().parse(new StringReader(command), connection.getSuggestionsProvider());
        return connection.getCommands().getCompletionSuggestions(parse, command.length());
    }
}
