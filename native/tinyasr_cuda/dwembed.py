"""Depthwise 7 by 7 filter, one block per time row, 19 outputs per thread."""

from functools import lru_cache

import torch

from .conv_cuda import SRC

HEADER = SRC.split('extern "C"', 1)[0]
BODY = r"""
extern "C" __global__ void embed(const H *__restrict__ x, const H *__restrict__ w,
              const H *__restrict__ bias, H *__restrict__ dst, int t) {
    constexpr int width=19, channels=128, pitch=channels*width;
    int j=threadIdx.x+blockIdx.x*blockDim.x;
    int b=blockIdx.z, row=blockIdx.y;
    int start=b*t*pitch+j;
    float y[width];
    #pragma unroll
    for(int s=0;s<width;s++) y[s]=f32(bias[j]);
    // Match the FP32 accumulation order of the channels-first depthwise kernel.
    #pragma unroll
    for(int q=0;q<7;++q) {
        float wc[7];
        #pragma unroll
        for(int p=0;p<7;++p) wc[p]=f32(w[(7*q+p)*channels+j]);
        int r=row+q-3;
        if((unsigned)r<(unsigned)t){
            #pragma unroll
            for(int s=0;s<width;s++){
                float a=f32(x[start+r*pitch+s*channels]);
                #pragma unroll
                for(int p=0;p<7;++p){
                    int k=s+3-p;
                    if(k>=0 && k<width)y[k]=fmaf(a,wc[p],y[k]);
                }
            }
        }
    }
    #pragma unroll
    for(int s=0;s<width;s++) dst[start+row*pitch+s*channels]=f16(y[s]);
}
"""


@lru_cache(maxsize=1)
def kernel():
    return torch.cuda._compile_kernel(BODY, "embed", header_code=HEADER)


def dwembed(x, w, bias):
    b, t, f, d = x.shape
    assert (f, d) == (19, 128) and x.is_contiguous() and x.dtype == torch.float16
    out = torch.empty_like(x)
    kernel()(grid=(1, t, b), block=(128, 1, 1), args=[x, w, bias, out, t])
    return out
