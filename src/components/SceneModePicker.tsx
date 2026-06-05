import { useAppStore, type SceneMode } from '@/store/useAppStore';
import { cn } from '@/lib/utils';

const modes: SceneMode[] = ['3D', '2.5D', '2D'];

export function SceneModePicker() {
  const sceneMode = useAppStore((s) => s.sceneMode);
  const setSceneMode = useAppStore((s) => s.setSceneMode);

  return (
    <div className="flex items-center gap-1.5">
      {modes.map((mode) => (
        <button
          key={mode}
          onClick={() => setSceneMode(mode)}
          className={cn(
            'rounded-md border px-2.5 py-1 font-mono text-xs font-medium transition-all',
            sceneMode === mode
              ? 'border-[--accent-amber] bg-[--accent-amber] text-[--bg-base] shadow-sm'
              : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]'
          )}
          aria-pressed={sceneMode === mode}
          title={`Switch to ${mode} view`}
        >
          {mode}
        </button>
      ))}
    </div>
  );
}
