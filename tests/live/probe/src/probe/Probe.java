package probe;

import java.util.List;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.block.*;
import org.bukkit.event.enchantment.EnchantItemEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Test-only server plugin for the bridge's live suite: writes every player-triggered event it sees to the server log
 * as "EVT ...", so a check can assert what the server actually received. Never install it on a real server.
 */
public class Probe extends JavaPlugin implements Listener {
    private void log(String s) { getLogger().info("EVT " + s); }
    @Override public void onEnable() { Bukkit.getPluginManager().registerEvents(this, this); }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (sender instanceof Player p) {
            Inventory inv = Bukkit.createInventory(null, 27, net.kyori.adventure.text.Component.text("Probe GUI"));
            ItemStack item = new ItemStack(Material.DIAMOND, 16);
            item.editMeta(m -> { m.displayName(net.kyori.adventure.text.Component.text("Probe Gem")); m.lore(List.of(net.kyori.adventure.text.Component.text("lore line one"), net.kyori.adventure.text.Component.text("lore line two"))); });
            inv.setItem(0, item); inv.setItem(1, new ItemStack(Material.GOLD_INGOT, 32));
            p.openInventory(inv);
        }
        return true;
    }
    @Override public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        log("TabComplete args=" + String.join(",", args));
        return List.of("alpha", "beta", "gamma");
    }

    @EventHandler public void on(EntityDamageByEntityEvent e) { log("EntityDamageByEntity " + e.getDamager().getName() + "->" + e.getEntity().getName() + " damage=" + e.getFinalDamage() + " cancelled=" + e.isCancelled()); }
    @EventHandler public void on(BlockDamageEvent e) { log("BlockDamage " + e.getBlock().getType() + " instaBreak=" + e.getInstaBreak()); }
    @EventHandler public void on(BlockDamageAbortEvent e) { log("BlockDamageAbort " + e.getBlock().getType()); }
    @EventHandler public void on(BlockBreakEvent e) { log("BlockBreak " + e.getBlock().getType()); }
    @EventHandler public void on(BlockPlaceEvent e) { log("BlockPlace " + e.getBlock().getType() + " sneaking=" + e.getPlayer().isSneaking()); }
    @EventHandler public void on(SignChangeEvent e) { log("SignChange lines=" + String.join("|", e.getLines())); }
    @EventHandler public void on(PlayerDropItemEvent e) { log("PlayerDropItem " + e.getItemDrop().getItemStack().getType() + " x" + e.getItemDrop().getItemStack().getAmount()); }
    @EventHandler public void on(PlayerSwapHandItemsEvent e) { log("PlayerSwapHandItems main=" + e.getMainHandItem().getType() + " off=" + e.getOffHandItem().getType()); }
    @EventHandler public void on(PlayerItemHeldEvent e) { log("PlayerItemHeld " + e.getPreviousSlot() + "->" + e.getNewSlot()); }
    @EventHandler public void on(PlayerInteractEvent e) { log("PlayerInteract " + e.getAction() + " hand=" + e.getHand() + " sneaking=" + e.getPlayer().isSneaking() + " block=" + (e.getClickedBlock() == null ? null : e.getClickedBlock().getType())); }
    @EventHandler public void on(PlayerInteractEntityEvent e) { log("PlayerInteractEntity " + e.getRightClicked().getType() + " sneaking=" + e.getPlayer().isSneaking()); }
    @EventHandler public void on(PlayerToggleSneakEvent e) { log("PlayerToggleSneak " + e.isSneaking()); }
    @EventHandler public void on(PlayerEditBookEvent e) { log("PlayerEditBook signing=" + e.isSigning() + " title=" + e.getNewBookMeta().getTitle() + " pages=" + e.getNewBookMeta().getPages()); }
    @EventHandler public void on(PlayerRespawnEvent e) { log("PlayerRespawn"); }
    @EventHandler public void on(PlayerQuitEvent e) { log("PlayerQuit " + e.getReason()); }
    @EventHandler public void on(PlayerJoinEvent e) { log("PlayerJoin locale=" + e.getPlayer().locale() + " view=" + e.getPlayer().getClientViewDistance()); }
    @EventHandler public void on(PlayerResourcePackStatusEvent e) { log("ResourcePackStatus " + e.getStatus()); }
    @EventHandler public void on(com.destroystokyo.paper.event.player.PlayerClientOptionsChangeEvent e) {
        log("ClientOptions locale=" + e.getLocale() + " view=" + e.getViewDistance() + " chat=" + e.getChatVisibility() + " colors=" + e.hasChatColorsEnabled() + " skin=" + e.getSkinParts().getRaw() + " hand=" + e.getMainHand() + " listing=" + e.allowsServerListings() + " particles=" + e.getParticleVisibility());
    }
    @EventHandler public void on(io.papermc.paper.event.player.PlayerCustomClickEvent e) { log("PlayerCustomClick " + e.getIdentifier() + " tag=" + (e.getTag() == null ? null : e.getTag().string())); }
    @EventHandler public void on(io.papermc.paper.event.player.AsyncChatEvent e) { log("AsyncChat " + net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(e.message())); }
    @EventHandler public void on(PlayerCommandPreprocessEvent e) { log("Command " + e.getMessage()); }
    @EventHandler public void on(InventoryOpenEvent e) { log("InventoryOpen " + e.getInventory().getType()); }
    @EventHandler public void on(InventoryCloseEvent e) { log("InventoryClose " + e.getInventory().getType() + " reason=" + e.getReason()); }
    @EventHandler public void on(InventoryClickEvent e) { log("InventoryClick click=" + e.getClick() + " action=" + e.getAction() + " rawSlot=" + e.getRawSlot() + " hotbar=" + e.getHotbarButton() + " cursor=" + e.getCursor().getType()); }
    @EventHandler public void on(InventoryDragEvent e) { log("InventoryDrag type=" + e.getType() + " slots=" + new java.util.TreeSet<>(e.getRawSlots())); }
    @EventHandler public void on(PrepareAnvilEvent e) { log("PrepareAnvil rename=" + e.getView().getRenameText()); }
    @EventHandler public void on(EnchantItemEvent e) { log("EnchantItem button=" + e.whichButton() + " cost=" + e.getExpLevelCost()); }
}
