package local.mcbridge;

import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/** Monotonic idle timer; 0 disables automatic shutdown. */
public final class IdleDeadline {
    private final long timeoutNanos;
    private final AtomicLong lastActivity;

    public IdleDeadline(int seconds, long now) {
        if (seconds < 0 || seconds > 86400) throw new IllegalArgumentException("idleSeconds must be 0..86400");
        timeoutNanos = TimeUnit.SECONDS.toNanos(seconds);
        lastActivity = new AtomicLong(now);
    }
    public void touch(long now) { lastActivity.set(now); }
    public boolean expired(long now, boolean captureActive) {
        if (captureActive) { touch(now); return false; }
        return timeoutNanos > 0 && now - lastActivity.get() >= timeoutNanos;
    }
    public long remainingSeconds(long now) {
        if (timeoutNanos == 0) return -1;
        return Math.max(0, TimeUnit.NANOSECONDS.toSeconds(Math.max(0, timeoutNanos - (now - lastActivity.get()))));
    }
}
