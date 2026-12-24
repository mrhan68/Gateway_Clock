// Class names shared by all pages
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2'
const button = `inline-flex items-center justify-center gap-2 px-4 min-h-[40px] rounded-lg text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${focus}`

export const btnPrimary = `${button} bg-emerald-500 text-white hover:bg-emerald-300`
export const btnSecondary = `${button} border border-zinc-700 text-zinc-200 hover:bg-dark-900`
export const btnDanger = `${button} bg-rose-400 text-white hover:bg-rose-300`
export const btnDangerOutline = `${button} border border-rose-400/50 text-rose-400 hover:bg-rose-500/10`
export const iconBtn = `w-10 h-10 flex-shrink-0 inline-flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-dark-900 transition-colors disabled:opacity-50 ${focus}`
export const link = `text-sm text-emerald-400 hover:text-emerald-300 hover:underline underline-offset-4 rounded ${focus}`
export const input =
  'w-full min-h-[40px] px-3 py-2 text-[15px] bg-white border border-zinc-600 rounded-lg text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 disabled:bg-dark-900 disabled:text-zinc-400'
export const checkbox = 'w-4 h-4 flex-shrink-0 accent-emerald-500'
export const heading = 'text-[17px] font-semibold text-zinc-100'
export const list = 'divide-y divide-zinc-800 border-y border-zinc-800'
export const note = 'text-[13px] text-zinc-400'
