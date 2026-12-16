"""Metal tiles for the offline GPU stages on both sides of the Core ML graph.

The subgroup operates on 8x8 matrices. Each lane holds two adjacent columns.
Partial tiles clamp the reads and only write real rows.
"""

import mlx.core as m

from .kernels import kernel

_linear = kernel(
    "linear_tile",
    ["x", "w", "bias", "res"],
    r"""
    // One subgroup per output rectangle, no scratch tiles.
    const uint lane = thread_index_in_simdgroup;
    const uint M=x_shape[0];
    const uint r0 = threadgroup_position_in_grid.y*32;
    const uint c0 = threadgroup_position_in_grid.x*32;
    const uint r = (lane/4 & 4) + (lane/2 & 3);
    const uint c = (lane/4 & 2)*2 + ((lane&1)*2);
    const int RM=4,RN=4;
    simdgroup_float8x8 sum[RM][RN];
    #pragma unroll
    for(int i=0;i<RM;i++){
        #pragma unroll
        for(int j=0;j<RN;j++)
            sum[i][j]=make_filled_simdgroup_matrix<float,8,8>(float(0));
    }
    #pragma clang loop unroll_count(2)
    for (uint k=0;k<K;k+=8) {
        simdgroup_half8x8 lhs[RM],rhs[RN];
        #pragma unroll
        for(int i=0;i<RM;i++) {
            uint rr=r0+8*i;
            if (ALIGNED) {
                simdgroup_load(lhs[i],x+min(rr,M-8)*K+k,K);
            } else {
                uint idx=min(rr+r,M-1)*K+k+c;
                reinterpret_cast<thread half2&>(lhs[i].thread_elements())=*reinterpret_cast<device const half2*>(x+idx);
            }
        }
        #pragma unroll
        for(int j=0;j<RN;j++){
            if(ACTIVATE) simdgroup_load(rhs[j],w+(c0+j*8)*K+k,K,ulong2(0),true);
            else simdgroup_load(rhs[j],w+k*N+c0+j*8,N);
        }
        #pragma unroll
        for(int i=0;i<RM;i++){
            #pragma unroll
            for(int j=0;j<RN;j++){
                int a=(i&1)?RN-1-j:j;
                simdgroup_multiply_accumulate(sum[i][a],lhs[i],rhs[a],sum[i][a]);
            }
        }
    }
    #pragma unroll
    for(int i=0;i<RM;i++){
        #pragma unroll
        for(int j=0;j<RN;j++){
            if (r0+r+i*8>=M) continue;
            uint col=c0+c+j*8,index=(r0+r+i*8)*N+col;
            float2 v=reinterpret_cast<thread float2&>(sum[i][j].thread_elements());
            float2 b=float2(*reinterpret_cast<device const half2*>(bias+col));
            half2 y=half2(float2(v)+b);
            if(ACTIVATE) {
                float2 a=float2(y);
                float2 u=a-4.0f;
                y=half2(max(u,0.0f)+log(1.0f+exp(-abs(u)))-0.08f*a-0.035f);
            } else {
                y+=*reinterpret_cast<device const half2*>(res+index);
            }
            *reinterpret_cast<device half2*>(out+index)=y;
        }
    }
    """,
)


def project(x, w, bias, residual=None):
    k = x.shape[-1]
    rows = x.size // k
    n = bias.size
    if n % 32 or k % 8 or w.size != n * k or rows == 0:
        raise ValueError("Unexpected projection shape")
    if residual is not None and residual.shape != (*x.shape[:-1], n):
        raise ValueError("Mismatched residual")
    return _linear(
        inputs=[x.reshape(-1, k), w, bias, x if residual is None else residual],
        grid=(n, (rows + 31) // 32, 1),
        threadgroup=(32, 1, 1),
        template=[("K", k), ("N", n), ("ACTIVATE", residual is None), ("ALIGNED", rows % 8 == 0)],
        output_shapes=[(*x.shape[:-1], n)],
        output_dtypes=[m.float16],
    )[0]


# The 7x7 filter reuses overlapping patches in registers. Preserve half
# products followed by single-precision accumulation for the depthwise stage.
embed = kernel(
    "embed_dw",
    ["x", "wt", "bias"],
    r"""
    int c=thread_position_in_grid.x, row=thread_position_in_grid.y*RH;
    int col=thread_position_in_grid.z%((19+RW-1)/RW)*RW;
    int b=thread_position_in_grid.z/((19+RW-1)/RW), t=x_shape[1];
    float sum[RH][RW];
    #pragma unroll
    for(int i=0;i<RH;i++){
        #pragma unroll
        for(int j=0;j<RW;j++) sum[i][j]=0.0f;
    }
    #pragma unroll
    for(int u=0;u<RH+6;u++) {
        int i=row+u-3;
        float v[RW+6];
        #pragma unroll
        for(int q=0;q<RW+6;q++){
            int j=col+q-3;
            v[q]=i>=0 && i<t && j>=0 && j<19 ? float(x[((b*t+i)*19+j)*128+c]) : 0.0f;
        }
        #pragma unroll
        for(int p=0;p<RH;p++){
            int f=u-p;
            if(f>=0 && f<7){
                #pragma unroll
                for(int q=0;q<7;q++) {
                    float w=float(wt[(f*7+q)*128+c]);
                    #pragma unroll
                    for(int z=0;z<RW;z++) sum[p][z]+=float(half(v[q+z])*half(w));
                }
            }
        }
    }
    #pragma unroll
    for(int i=0;i<RH;i++) {
        #pragma unroll
        for(int j=0;j<RW;j++){
            if(row+i<t && col+j<19)
                out[((b*t+row+i)*19+col+j)*128+c]=half(sum[i][j])+bias[c];
        }
    }
""",
)


def dw(x, wt, bias):
    rh, rw = 3, 4
    return embed(
        inputs=[x, wt, bias],
        grid=(128, (x.shape[1] + rh - 1) // rh, x.shape[0] * ((19 + rw - 1) // rw)),
        threadgroup=(64, 1, 1),
        template=[("RH", rh), ("RW", rw)],
        output_shapes=[x.shape],
        output_dtypes=[x.dtype],
    )[0]


# 3x3 filter bank, bias and Swoosh-R. The first convolution expands the
# 80 mel bands to eight channels, the next two use 8x8 subgroup products.
first = kernel(
    "conv0",
    ["x", "w", "bias"],
    r"""
    uint pos=thread_position_in_grid.x;
    uint row=thread_position_in_grid.y;
    uint b=row/(x_shape[1]-2),f=pos%80,col=pos/80;
    device const half *src=x+(row+2*b)*80+f;
    float4 acc=0;
    #pragma unroll
    for(int q=0;q<3;q++){
        #pragma unroll
        for(int p=0;p<3;p++){
            int y=int(f)+p-1;
            float v= y>=0 && y<80 ? float(src[q*80+p-1]) : 0.0f;
            float4 k=float4(*reinterpret_cast<device const half4*>(w+8*(3*q+p)+4*col));
            acc+=v*k;
        }
    }
    float4 a=float4(half4(acc)+*reinterpret_cast<device const half4*>(bias+4*col));
    float4 r=a-1.0f;
    half4 z=half4(max(r,0.0f)+log(1.0f+exp(-abs(r)))-.08f*a-.3132617f);
    *reinterpret_cast<device half4*>(out+(row*80+f)*8+4*col)=z;
""",
)
conv = kernel(
    "stride2",
    ["x", "w", "bias", "lengths"],
    r"""
    uint lane=thread_index_in_simdgroup;
    uint r0=threadgroup_position_in_grid.y*(R*8);
    uint c0=threadgroup_position_in_grid.x*(C*8);
    uint r=(lane/4 & 4)+(lane/2 & 3);
    uint c=(lane/4 & 2)*2+(lane&1)*2;
    uint s=x_shape[1],t=(s-3)/STRIDE+1,rows=x_shape[0]*t*OW;
    simdgroup_float8x8 sum[R][C];
    uint bases[R];
    #pragma unroll
    for(int i=0;i<R;i++){
        uint z=min(r0+r+i*8,rows-1),row=z/OW,b=row/t;
        bases[i]=((b*s+(row%t)*STRIDE)*IW+(z%OW)*2)*D+c;
        #pragma unroll
        for(int j=0;j<C;j++)sum[i][j]=make_filled_simdgroup_matrix<float,8,8>(0.f);
    }
    #pragma clang loop unroll_count(1)
    for(uint q=0;q<9*D;q+=8){
        uint v=q/D;
        uint offset=(v/3*IW+v%3)*D+(q%D);
        simdgroup_half8x8 a[R],k[C];
        #pragma unroll
        for(int i=0;i<R;i++){
            reinterpret_cast<thread half2&>(a[i].thread_elements())=
                *reinterpret_cast<device const half2*>(x+bases[i]+offset);
        }
        #pragma unroll
        for(int j=0;j<C;j++){
            simdgroup_load(k[j],w+q*N+c0+8*j,N);
        }
        #pragma unroll
        for(int i=0;i<R;i++){
            #pragma unroll
            for(int j=0;j<C;j++) {
                int n=(i&1)?C-j-1:j;
                simdgroup_multiply_accumulate(sum[i][n],a[i],k[n],sum[i][n]);
            }
        }
    }
    #pragma unroll
    for(int i=0;i<R;i++){
        uint z=r0+r+i*8,row=z/OW,b=row/t;
        if(z<rows){
            bool valid=!MASK || row%t<lengths[b];
            #pragma unroll
            for(int j=0;j<C;j++){
                uint col=c0+c+j*8;
                half2 raw=half2(reinterpret_cast<thread float2&>(sum[i][j].thread_elements()));
                float2 a=float2(raw+*reinterpret_cast<device const half2*>(bias+col));
                float2 r=a-1.0f;
                half2 h=valid ? half2(max(r,0.0f)+log(1.0f+exp(-abs(r)))-.08f*a-.3132617f):half2(0);
                *reinterpret_cast<device half2*>(out+z*N+col)=h;
            }
        }
    }
""",
)


def projections(e):
    return {
        i: m.contiguous(
            e.w[f"encoder_embed.conv.{i}.weight"]
            .reshape(e.w[f"encoder_embed.conv.{i}.bias"].size, -1)
            .T
        )
        for i in [0, 4, 7]
    }


def zero(e, x):
    b, t, _ = x.shape
    return first(
        inputs=[x, e.subsample_w[0], e.w["encoder_embed.conv.0.bias"]],
        grid=(160, b * (t - 2), 1),
        threadgroup=(160, 1, 1),
        output_shapes=[(b, t - 2, 80, 8)],
        output_dtypes=[m.float16],
    )[0]


def apply(e, i, x, lengths):
    r, c = 4, 4
    b, s, u, d = x.shape
    n, stride, w = (32, 2, 39) if i == 4 else (128, 1, 19)
    t = (s - 3) // stride + 1
    tiles = (b * t * w + r * 8 - 1) // (r * 8)
    return conv(
        inputs=[x, e.subsample_w[i], e.w[f"encoder_embed.conv.{i}.bias"], lengths],
        grid=(n // (c * 8) * 32, tiles, 1),
        threadgroup=(32, 1, 1),
        template=[
            ("R", r),
            ("C", c),
            ("D", d),
            ("N", n),
            ("STRIDE", stride),
            ("IW", u),
            ("OW", w),
            ("MASK", i == 7),
        ],
        output_shapes=[(b, t, w, n)],
        output_dtypes=[m.float16],
    )[0]
