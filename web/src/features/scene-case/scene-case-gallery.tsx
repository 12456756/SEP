'use client';

import Link from 'next/link';
import { ArrowUpLeft, Film, Play, RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import { AuroraBackground } from '@/components/ui/aurora-background';
import { usePublicSceneCases, type PublicSceneCase } from './use-scene-cases';

function CaseVideo({ item, onPlay }: { item: PublicSceneCase; onPlay: (video: HTMLVideoElement) => void }) {
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const duration = item.duration ? Math.ceil(item.duration) : null;
  return <article className="min-w-0">
    <div className="relative aspect-video overflow-hidden rounded-lg border border-glassline bg-black">
      {started && !failed ? <video className="size-full object-contain" src={item.videoUrl} poster={item.coverUrl}
        autoPlay playsInline controls aria-label={item.title} onPlay={event => onPlay(event.currentTarget)}
        onError={() => setFailed(true)} /> :
        <button className="group absolute inset-0 grid size-full place-items-center focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-white"
          type="button" aria-label={`播放 ${item.title}`} onClick={() => { setFailed(false); setStarted(true); }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="absolute inset-0 size-full object-contain" src={item.coverUrl} alt="" loading="lazy" />
          <span className="relative grid size-14 place-items-center rounded-full bg-black/65 text-white ring-1 ring-white/55 transition group-hover:bg-black/85 sm:size-16">
            {failed ? <RefreshCw size={23} /> : <Play size={24} fill="currentColor" className="translate-x-0.5" />}
          </span>
          {duration !== null && <span className="absolute bottom-3 right-3 rounded bg-black/70 px-2 py-0.5 text-xs tabular-nums text-white">
            {Math.floor(duration / 60)}:{String(duration % 60).padStart(2, '0')}
          </span>}
        </button>}
    </div>
    <div className="pt-4">
      <p className="break-words text-xs font-medium text-gtext-muted">{item.category}</p>
      <h2 className="mt-1 break-words text-lg font-semibold text-gtext-primary sm:text-xl">{item.title}</h2>
      <p className="mt-1 break-words text-sm leading-relaxed text-gtext-secondary">{item.description}</p>
      {failed && <p className="mt-2 text-sm text-danger" role="alert">视频暂时无法播放，请重试。</p>}
    </div>
  </article>;
}

export function SceneCaseGallery() {
  const query = usePublicSceneCases();
  const active = useRef<HTMLVideoElement | null>(null);
  const onPlay = (video: HTMLVideoElement) => {
    if (active.current && active.current !== video) active.current.pause();
    active.current = video;
  };
  return <AuroraBackground className="min-h-dvh">
    <Link href="/" className="glass-card fixed right-4 top-4 z-30 inline-flex items-center gap-2 rounded-full border border-glassline px-4 py-2.5 text-sm font-medium text-gtext-primary shadow-sm backdrop-blur-xl focus-visible:outline focus-visible:outline-2 sm:right-7 sm:top-6">
      <ArrowUpLeft size={17} aria-hidden />返回首页
    </Link>
    <main className="mx-auto w-full max-w-6xl px-5 pb-20 pt-24 sm:px-8 sm:pt-28">
      <h1 className="mb-7 border-b border-glassline pb-5 text-3xl font-semibold text-gtext-primary sm:mb-9 sm:text-4xl">场景案例</h1>
      {query.isPending && <p className="py-12 text-center text-sm text-gtext-secondary" role="status">正在加载案例…</p>}
      {query.isError && <div className="py-12 text-center text-sm text-gtext-secondary" role="alert">
        案例暂时无法加载。 <button className="underline underline-offset-4" onClick={() => void query.refetch()}>重试</button>
      </div>}
      {query.data?.length === 0 && <div className="flex flex-col items-center gap-3 py-16 text-sm text-gtext-secondary"><Film size={25} aria-hidden />暂无已发布的场景案例</div>}
      <div className={query.data?.length === 1 ? 'mx-auto max-w-3xl' : 'grid grid-cols-1 gap-x-8 gap-y-10 md:grid-cols-2'}>
        {query.data?.map(item => <CaseVideo key={`${item.id}:${item.videoUrl}:${item.coverUrl}`} item={item} onPlay={onPlay} />)}
      </div>
    </main>
  </AuroraBackground>;
}
