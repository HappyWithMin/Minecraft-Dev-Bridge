package local.mcbridge;

/** Bounded sampling schedule. Missing render slots are skipped, never duplicated. */
public record CapturePlan(int width, int height, int fps, int durationMs, int count) {
    public static CapturePlan of(int width, int height, int fps, int durationMs, boolean single) {
        if(width<640 || width>3840 || height<360 || height>2160)
            throw new IllegalArgumentException("Resolution must be 640..3840 by 360..2160");
        if(fps<1 || fps>30 || durationMs<100 || durationMs>10000)
            throw new IllegalArgumentException("fps must be 1..30; durationMs must be 100..10000");
        int count=single?1:(int)Math.ceil((long)durationMs*fps/1000.0);
        if(count>120 || (long)count*width*height>250_000_000L)
            throw new IllegalArgumentException("Capture exceeds 120 frames or 250 million total pixels; lower fps, duration or resolution");
        return new CapturePlan(width,height,fps,durationMs,count);
    }
    private static final java.time.format.DateTimeFormatter STAMP=java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss");
    private static final java.util.regex.Pattern LABEL=java.util.regex.Pattern.compile("[A-Za-z0-9_-]{1,40}");
    private static final java.util.regex.Pattern ID=java.util.regex.Pattern.compile(
        "\\d{8}-\\d{6}-(shot|clip)(-[A-Za-z0-9_-]{1,40})?-[0-9a-f]{8}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}");
    /** Sortable, readable evidence id: 20261108-153012-shot-xm157-lens-3fdd95df (local time). */
    public static String newId(boolean single, String label, java.time.LocalDateTime now, java.util.UUID uuid) {
        if(label!=null && !label.isEmpty() && !LABEL.matcher(label).matches())
            throw new IllegalArgumentException("label must be 1..40 of A-Z a-z 0-9 _ -");
        String tag=label==null||label.isEmpty()?"":"-"+label;
        return STAMP.format(now)+"-"+(single?"shot":"clip")+tag+"-"+uuid.toString().substring(0,8);
    }
    /** New ids plus bare UUIDs written before 2026-11-08. */
    public static boolean validId(String id) {return id!=null && ID.matcher(id).matches();}
    public int slot(long elapsedNs) {return (int)(elapsedNs*fps/1_000_000_000L);}
    public double scheduledMs(int slot) {return slot*1000.0/fps;}

    public int encoders(boolean windowsRtx,int processors) {
        if(!windowsRtx||count<=1||(long)width*height>2_073_600)return 1;
        return Math.min(4,Math.max(1,processors/3));
    }
    public int maxPending(int workers) {
        if(workers==1)return 2;
        // Cap outstanding raw pixels at 48 MiB for parallel encoding, at most two waves plus jitter.
        return (int)Math.min(2*workers+2,(48L<<20)/(4L*width*height));
    }
}
