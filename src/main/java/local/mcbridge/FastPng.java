package local.mcbridge;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.util.zip.*;

/** Lossless RGBA PNG with a cheap Sub filter and fast deflate, without global STB settings. */
public final class FastPng {
    public static void write(ByteBuffer pixels,int width,int height,Path file) throws IOException {
        write(pixels,width,height,file,0);
    }
    public static void write(ByteBuffer pixels,int width,int height,Path file,long minFree) throws IOException {
        int stride=Math.multiplyExact(width,4);
        ByteBuffer rgba=pixels.duplicate();
        if(width<=0||height<=0||rgba.remaining()!=(long)stride*height)throw new IllegalArgumentException("RGBA buffer size mismatch");
        // Check free space on the encoder thread, without allocating an entire compressed frame.
        if(minFree>0&&Files.getFileStore(file.toAbsolutePath().getParent()).getUsableSpace()-5L*width*height-1048576L<minFree)
            throw new IOException("LOW_DISK_SPACE");
        try(DataOutputStream out=new DataOutputStream(new BufferedOutputStream(minFree>0?
            Files.newOutputStream(file,StandardOpenOption.CREATE_NEW):Files.newOutputStream(file)))) {
            out.writeLong(0x89504e470d0a1a0aL);
            ByteArrayOutputStream header=new ByteArrayOutputStream();
            DataOutputStream h=new DataOutputStream(header);h.writeInt(width);h.writeInt(height);h.write(new byte[]{8,6,0,0,0});
            chunk(out,"IHDR",header.toByteArray());
            // One continuous zlib stream, split into bounded IDAT chunks instead of cloning a frame.
            OutputStream idat=new OutputStream(){
                public void write(int b)throws IOException{throw new IOException("Expected a bulk deflate block");}
                public void write(byte[] b,int off,int len)throws IOException{chunk(out,"IDAT",b,off,len);}
            };
            Deflater deflater=new Deflater(Deflater.BEST_SPEED);
            try(OutputStream zip=new BufferedOutputStream(new DeflaterOutputStream(idat,deflater,131072),131072)) {
                byte[] raw=new byte[stride],filtered=new byte[stride+1];filtered[0]=1;
                for(int y=0;y<height;y++) {
                    rgba.get(raw);
                    System.arraycopy(raw,0,filtered,1,4);
                    for(int x=4;x<stride;x++)filtered[x+1]=(byte)(raw[x]-raw[x-4]);
                    zip.write(filtered);
                }
            } finally {deflater.end();}
            chunk(out,"IEND",new byte[0]);
        }
    }
    private static void chunk(DataOutputStream out,String type,byte[] bytes) throws IOException {
        chunk(out,type,bytes,0,bytes.length);
    }
    private static void chunk(DataOutputStream out,String type,byte[] bytes,int offset,int length) throws IOException {
        byte[] name=type.getBytes(java.nio.charset.StandardCharsets.US_ASCII);CRC32 crc=new CRC32();crc.update(name);crc.update(bytes,offset,length);
        out.writeInt(length);out.write(name);out.write(bytes,offset,length);out.writeInt((int)crc.getValue());
    }
}
