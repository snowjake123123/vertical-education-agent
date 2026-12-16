import ParentPortal from './ParentPortal';

/**
 * 微信小程序演示容器：
 * 复用家长端 H5 的真实接口与鉴权，只提供小程序外壳与页面入口。
 * 真实小程序发布需企业主体 AppID、微信开发者工具上传与模板消息审核，此页明确标注为演示边界。
 */
export default function MiniProgram() {
  return (
    <div className="min-h-screen bg-slate-100 pb-8">
      <div className="sticky top-0 z-20 border-b border-amber-100 bg-amber-50/95 px-4 py-2 backdrop-blur">
        <div className="mx-auto flex max-w-[460px] items-center gap-2">
          <span className="rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">小程序演示容器</span>
          <span className="text-[10px] text-amber-700/80">复用 H5 真实接口 · 真实发布需企业 AppID</span>
          <a href="/h5" className="ml-auto text-[10px] text-amber-700 underline">切到 H5</a>
        </div>
      </div>
      <div className="mx-auto max-w-[460px] bg-white shadow-sm">
        <ParentPortal />
      </div>
    </div>
  );
}
