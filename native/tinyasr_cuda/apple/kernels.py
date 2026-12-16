"""Metal kernels for the fixed Russian TZF3 architecture. Reductions accumulate in FP32."""

import mlx.core as mx


def kernel(name, inputs, source, outputs=("out",)):
    return mx.fast.metal_kernel(
        name="tinyasr_" + name, input_names=inputs, output_names=list(outputs), source=source
    )


_frames = kernel(
    "frames",
    ["pcm", "lens", "win", "counts"],
    r"""
    const uint j = thread_position_in_grid.x;
    const uint r = thread_position_in_grid.y;
    const uint b = thread_position_in_grid.z;
    const int length = lens[b];
    int center=int(r)*160+80;
    if (ADAPTIVE) center=int((float(r)+0.5f)*float(length)/float(counts[b]));
    const int i = center - 200 + int(j);
    const int k = max(0, min(max(i, -1-i), 2*length-1-max(i,-1-i)));
    const uint off = b*pcm_shape[1];
    float x = j<400 ? float(pcm[off+k])*(IS_PCM16 ? 0x1p-15f : 1.0f) : 0.0f;
    threadgroup float partial[16];
    float s = simd_sum(x);
    if ((j&31)==0) partial[j/32] = s;
    threadgroup_barrier(mem_flags::mem_threadgroup);
    float mean = simd_sum((j&31)<16 ? partial[j&31] : 0.0f) * 0.0025f;
    const int n = i - int(j!=0);
    const int p = max(0, min(max(n, -1-n), 2*length-1-max(n,-1-n)));
    const float prev = j<400 ? float(pcm[off+p])*(IS_PCM16 ? 0x1p-15f : 1.0f) : 0.0f;
    const float w = j<400 ? win[j] : 0.0f;
    out[(b*threads_per_grid.y+r)*512+j] = ((x-mean)-0.97f*(prev-mean))*w;
""",
)


def frames(pcm, lengths, window, counts=None, rows=None):
    b, n = pcm.shape
    adaptive = counts is not None
    t = rows if adaptive else (n + 80) // 160
    return _frames(
        inputs=[pcm, lengths, window, counts if adaptive else lengths],
        template=[("IS_PCM16", pcm.dtype == mx.int16), ("ADAPTIVE", adaptive)],
        grid=(512, t, b),
        threadgroup=(512, 1, 1),
        output_shapes=[(b, t, 512)],
        output_dtypes=[mx.float32],
    )[0]


# Each of the 80 triangular filters touches at most 16 adjacent FFT bins.
# Read the interleaved real/imaginary pair directly, without a power matrix.
_sparse = kernel(
    "sparse_mel",
    ["spec", "first", "weights"],
    r"""
    uint i=thread_position_in_grid.x, row=i/80, band=i%80;
    uint start=first[band];
    float sum=0.0f;
    for(uint k=0;k<16;k++) {
        float w=weights[k*80+band];
        if (w>0.0f) {
            uint j=(row*257+start+k)*2;
            float a=spec[j], b=spec[j+1];
            sum=fma(a*a+b*b,w,sum);
        }
    }
    out[i]=half(log(max(sum,0x1p-23f)));
""",
)


def logmel(frames, params):
    spec = mx.fft.rfft(frames, n=512, axis=-1).view(mx.float32)
    b, t, _ = spec.shape
    return _sparse(
        inputs=[spec, *params],
        grid=(b * t * 80, 1, 1),
        threadgroup=(128, 1, 1),
        output_shapes=[(b, t, 80)],
        output_dtypes=[mx.float16],
    )[0]


_swoosh = kernel(
    "swoosh",
    ["inp"],
    r"""
    uint i=thread_position_in_grid.x;
    float x=float(inp[i]);
    float u=x-(LEFT?4.0f:1.0f);
    out[i]=half(max(u,0.0f)+log(1.0f+exp(-abs(u)))-0.08f*x-(LEFT?0.035f:0.3132617f));
""",
)


def swoosh(x, left):
    return _swoosh(
        inputs=[x],
        template=[("LEFT", left)],
        grid=(x.size, 1, 1),
        threadgroup=(256, 1, 1),
        output_shapes=[x.shape],
        output_dtypes=[mx.float16],
    )[0]


_norm = kernel(
    "norm",
    ["inp", "bias", "scale"],
    r"""
    uint j=thread_position_in_grid.x;
    uint row=thread_position_in_grid.y;
    uint i=row*D+j;
    float sum=0.0f;
    #pragma unroll
    for(int q=0; q<D; q+=32){
        float x=float(inp[i+q])-float(bias[j+q]);
        sum+=x*x;
    }
    float s=scale*rsqrt(simd_sum(sum)/float(D));
    #pragma unroll
    for(int q=0; q<D; q+=32) out[i+q]=half(float(inp[i+q])*s);
""",
)


def norm(x, bias, scale):
    d = x.shape[-1]
    return _norm(
        inputs=[x, bias, scale],
        template=[("D", d)],
        grid=(32, x.size // d, 1),
        threadgroup=(32, 1, 1),
        output_shapes=[x.shape],
        output_dtypes=[x.dtype],
    )[0]


_attention = kernel(
    "attention",
    ["scores", "pq", "pos", "lens"],
    r"""
    uint j=thread_position_in_grid.x, row=thread_position_in_grid.y;
    uint t=scores_shape[3], h=scores_shape[1], i=row%t, head=row/t%h, b=row/(t*h);
    uint len=uint(lens[b]);
    uint qoff=((b*t+i)*h+head)*4;
    float4 q=float4(pq[qoff],pq[qoff+1],pq[qoff+2],pq[qoff+3]);
    float a[STRIPS];
    float best=-INFINITY;
    #pragma unroll
    for (uint z=0;z<STRIPS;++z) {
        uint col=z*32+j;
        float v=-INFINITY;
        if(col<len) {
            uint idx=(head*4095+2047-i+col)*4;
            float4 k=float4(pos[idx],pos[idx+1],pos[idx+2],pos[idx+3]);
            v=float(scores[row*t+col])+dot(q,k);
        }
        best=max(best,v); a[z]=v;
    }
    best=simd_max(best);
    float sum=0.0f;
    #pragma unroll
    for(uint z=0;z<STRIPS;++z) {a[z]=exp(a[z]-best);sum+=a[z];}
    float inv=1.0f/simd_sum(sum);
    #pragma unroll
    for(uint z=0;z<STRIPS;++z) {
        uint col=z*32+j;
        if(col<t) out[row*t+col]=half(a[z]*inv);
    }
""",
)


def attention(scores, pq, pos, lens):
    b, h, t, _ = scores.shape
    strips = 1 << ((t - 1).bit_length() - 5) if t > 32 else 1
    return _attention(
        inputs=[scores, pq, pos, lens],
        template=[("STRIPS", strips)],
        grid=(32, b * h * t, 1),
        threadgroup=(32, 1, 1),
        output_shapes=[scores.shape],
        output_dtypes=[mx.float16],
    )[0]


_dw = kernel(
    "depthwise",
    ["inp", "lengths", "wc", "wm", "bc", "bm", "scale"],
    r"""
    uint j=thread_position_in_grid.x;
    int start=int(thread_position_in_grid.y)*R;
    int b=thread_position_in_grid.z, t=inp_shape[1], d=inp_shape[2];
    int length=lengths[b];
    float v[K+R-1], causal[R], center[R];
    #pragma unroll
    for(int q=0;q<K+R-1;++q) {
        int pos=start+q-K/2;
        v[q]=pos>=0 && pos<length ? float(inp[(b*t+pos)*d+j]) : 0.0f;
    }
    #pragma unroll
    for(int q=0;q<R;++q){causal[q]=float(bc[j]);center[q]=float(bm[j]);}
    #pragma unroll
    for(int q=0;q<K;++q){
        float u=q<=K/2 ? float(wc[q*d+j]) : 0.0f;
        float w=float(wm[q*d+j]);
        #pragma unroll
        for(int p=0;p<R;++p) {
            if(q<=K/2) causal[p]+=v[q+p]*u;
            center[p]+=v[q+p]*w;
        }
    }
    #pragma unroll
    for(int p=0;p<R;++p){
        int l=start+p, r=l+K-length;
        if(l<t){
            float s=1.0f;
            if(l<K)s+=float(scale[l*d+j]);
            if(r>=0&&r<K)s+=float(scale[(K+r)*d+j]);
            float y=causal[p]+s*center[p], u=y-1.0f;
            out[(b*t+l)*d+j]=half(max(u,0.0f)+log(1.0f+exp(-abs(u)))-0.08f*y-0.3132617f);
        }
    }
""",
)


def depthwise(x, lengths, params):
    b, t, d = x.shape
    k = params[1].shape[0]
    r = 8
    return _dw(
        inputs=[x, lengths, *params],
        template=[("K", k), ("R", r)],
        grid=(d, (t + r - 1) // r, b),
        threadgroup=(64, 1, 1),
        output_shapes=[x.shape],
        output_dtypes=[x.dtype],
    )[0]


# Streaming steps have at most 16 new frames. Keep both causal and local
# terms in registers and read cached frames only on the causal path.
_online_dw = kernel(
    "online_dw",
    ["buf", "wc", "wm", "bc", "bm", "scale"],
    r"""
    uint j=thread_position_in_grid.x, d=threads_per_grid.x;
    int i=thread_position_in_grid.y,t=threads_per_grid.y,b=thread_position_in_grid.z;
    int row=b*(t+K/2)+i;
    float causal=0.0f, local=0.0f;
    #pragma unroll
    for(int q=0;q<K;q++){
        if(q<=K/2) causal+=float(half(buf[(row+q)*d+j]*wc[q*d+j]));
        if(i+q>=K/2 && i+q<t+K/2)
            local+=float(half(buf[(row+q)*d+j]*wm[q*d+j]));
    }
    half a=half(causal)+bc[j], c=half(local)+bm[j];
    half edge=half(1)+scale[i*d+j]+scale[(2*K+i-t)*d+j];
    float y=float(half(a+half(c*edge))), u=y-1.0f;
    out[(b*t+i)*d+j]=half(max(u,0.0f)+log(1.0f+exp(-abs(u)))-0.08f*y-0.3132617f);
""",
)


def online_dw(buf, params):
    k = params[1].shape[0]
    b, n, d = buf.shape
    t = n - k // 2
    assert 0 < t < k
    return _online_dw(
        inputs=[buf, *params],
        template=[("K", k)],
        grid=(d, t, b),
        threadgroup=(64, 1, 1),
        output_shapes=[(b, t, d)],
        output_dtypes=[mx.float16],
    )[0]


# Score the fixed 32-channel query and four positional channels directly
# against the bounded history. A SIMD group normalizes one output row.
_online_attention = kernel(
    "online_attention",
    ["raw", "history", "pos", "mask"],
    r"""
    uint j=thread_position_in_grid.x, row=thread_position_in_grid.y;
    uint t=raw_shape[1], h=raw_shape[2]/68, s=history_shape[1];
    uint i=row%t, head=row/t%h, b=row/(t*h);
    device const half4* rp=reinterpret_cast<device const half4*>(raw+(b*t+i)*h*68);
    device const half4* q=rp+head*8;
    float4 pq=float4(rp[16*h+head]);
    device const half4 *kh=reinterpret_cast<device const half4*>(history);
    uint r=s+t-1;
    float best=-INFINITY;
    float a[STRIPS];
    #pragma unroll
    for(uint z=0;z<STRIPS;++z) {
        uint col=z*32+j;
        float v=-INFINITY;
        if(col<s && !mask[b*s+col]){
            device const half4* k=kh+((b*s+col)*h+head)*8;
            float acc=0;
            #pragma unroll
            for(uint n=0;n<8;n++) acc+=dot(float4(q[n]),float4(k[n]));
            uint m=head*4*r+col+t-1-i;
            float4 rel=float4(pos[m],pos[m+r],pos[m+2*r],pos[m+3*r]);
            v=float(half(acc)+half(dot(pq,rel)));
        }
        a[z]=v;
        best=max(best,v);
    }
    best=simd_max(best);
    float sum=0;
    #pragma unroll
    for(uint z=0;z<STRIPS;++z){a[z]=exp(a[z]-best);sum+=a[z];}
    float inv=1.0f/simd_sum(sum);
    #pragma unroll
    for(uint z=0;z<STRIPS;++z) {
        uint col=z*32+j;
        if(col<s) out[row*s+col]=half(a[z]*inv);
    }
""",
)


def online_attention(raw, history, pos, mask):
    b, t, width = raw.shape
    h = width // 68
    s = history.shape[1]
    return _online_attention(
        inputs=[raw, history, pos, mask],
        template=[("STRIPS", (s + 31) // 32)],
        grid=(32, b * h * t, 1),
        threadgroup=(32, 1, 1),
        output_shapes=[(b, h, t, s)],
        output_dtypes=[mx.float16],
    )[0]
