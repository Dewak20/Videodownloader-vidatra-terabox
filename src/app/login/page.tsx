import { Lock } from 'lucide-react';

export const metadata = { title: 'Masuk — VidFlow Downloader' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const { error, next } = await searchParams;

  return (
    <main className="flex-1 flex items-center justify-center px-4 py-24">
      <form
        method="POST"
        action="/api/login"
        className="w-full max-w-sm rounded-2xl bg-surface border border-surfaceLight/60 p-6 space-y-4"
      >
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-blue-400" />
          <h1 className="text-sm font-bold text-white">VidFlow pribadi</h1>
        </div>
        <p className="text-xs text-gray-400">Masukkan password untuk membuka aplikasi.</p>
        <input type="hidden" name="next" value={next || '/'} />
        <input
          type="password"
          name="password"
          autoFocus
          required
          placeholder="Password"
          className="w-full rounded-xl bg-black/40 border border-surfaceLight px-3 py-2.5 text-sm text-white outline-none focus:border-blue-500"
        />
        {error && <p className="text-xs text-red-400">Password salah.</p>}
        <button
          type="submit"
          className="w-full rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold py-2.5 transition-colors"
        >
          Masuk
        </button>
      </form>
    </main>
  );
}
