package local.mcbridge;

import java.util.concurrent.TimeUnit;

public class IdleDeadlineTest {
    public static void main(String[] args) {
        long start = TimeUnit.SECONDS.toNanos(100);
        IdleDeadline timer = new IdleDeadline(30, start);
        if (timer.expired(start + TimeUnit.SECONDS.toNanos(29), false)) throw new AssertionError("early stop");
        timer.touch(start + TimeUnit.SECONDS.toNanos(20));
        if (timer.expired(start + TimeUnit.SECONDS.toNanos(30), false)) throw new AssertionError("activity ignored");
        if (timer.expired(start + TimeUnit.SECONDS.toNanos(60), true)) throw new AssertionError("active capture stopped");
        if (timer.expired(start + TimeUnit.SECONDS.toNanos(89), false)) throw new AssertionError("capture did not refresh");
        if (!timer.expired(start + TimeUnit.SECONDS.toNanos(90), false)) throw new AssertionError("idle did not expire");
        if (new IdleDeadline(0,start).expired(start + TimeUnit.DAYS.toNanos(1), false)) throw new AssertionError("disabled timer stopped");
        try { new IdleDeadline(-1,start); throw new AssertionError("invalid timeout accepted"); }
        catch (IllegalArgumentException expected) { }
    }
}
