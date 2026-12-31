'use client'

// GlassSelect — a select whose list is one body of liquid glass with its trigger: it swells out
// of the whole button, holds on by a neck that thins and snaps, and closes by the same motion
// played backwards (GlassPopup, `glass-popup.tsx`).
//
//   <GlassSelect label="Role" placeholder="Pick a role" options={[{ value: 'admin', label: 'Admin' }]} />
//
// A long list: give its options a `group` and they stand under its name; `search` puts a field over
// them that narrows them as you type, by their label or their group's name.
//
//   <GlassSelect label="City" search="Search cities" options={[{ value: 'izmir', label: 'Izmir', group: 'Türkiye' }]} />
//
// UI SDK owns the behaviour (keyboard, typeahead, focus, the top layer, positioning, ARIA); the
// kit's engine owns the material. Needs @ui-sdk/core and @ui-sdk/react.
// Without WebGL2 it is a plain frosted list.

import {
  Select,
  SelectContent,
  SelectEmpty,
  SelectGroup,
  SelectGroupLabel,
  SelectInput,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectList,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  type SelectProps,
} from '@ui-sdk/react/select'
import { matchRanges, matchSegments } from '@ui-sdk/react/text-match'
import { useContext, useMemo, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react'
import { twMerge } from 'tailwind-merge'

import type { GlassTempo } from './engine.js'
import { GlassButtonSurface, GlassPopupAnchor, GlassPopupContext, GlassPopupSurface, useGlassPopup } from './glass-popup.js'
import type { GlassSurface } from './glass-surface.js'

export type GlassSelectOption = {
  value: string
  label: ReactNode
  disabled?: boolean | undefined
  /** The heading it stands under. Options of one group stand next to each other. */
  group?: string
}

export type GlassSelectProps = {
  label: ReactNode
  options: GlassSelectOption[]
  /** 设置行已经显示标签时只提供读屏名称。 */
  'aria-label'?: string
  value?: string | null
  defaultValue?: string | null
  onValueChange?: (value: string | null) => void
  placeholder?: string
  /** A field over the options that narrows them as you type; the text is its placeholder and its name (`Search cities`). For a long list. An option whose label is not plain text is found by its text on the page. */
  search?: string
  /** Shown when nothing matches the search. Default `No results`. */
  empty?: ReactNode
  disabled?: boolean
  name?: string
  /** `quick`: it opens in 250 ms and shuts in 200 (Emil Kowalski's timings for a list that opens), the same motion played faster. Default: the page's tempo (`setGlassTempo`), else `default`, the time it was made with. */
  tempo?: GlassTempo
  /** Which glass the control is made of: `hybrid`, the kit's own `liquid` or the milky `frosted` (see glass-surface.tsx). Default: the nearest GlassSurfaceProvider's, else `hybrid`. */
  surface?: GlassSurface
  className?: string | undefined
}

/** Where `query` is in `text`, as UI SDK's own filter finds it: case and accents by the rules of the browser's language. */
const found = (text: string, query: string) => (query.trim() ? matchRanges(text, query, 'contains') : [])

/** An option's text while something is typed: the letters that match stand out, the rest step back. */
const matched = (text: string, query: string) => {
  const ranges = found(text, query)
  return ranges.length ? matchSegments(text, ranges).map((s, i) => (s.match ? s.text : <span key={i} className="opacity-60">{s.text}</span>)) : text
}

// 组合表单和选项数组共用 Select 的按钮、列表与动画。按钮内可保留原有图标和快捷键。
function Root({ children, tempo, surface, matchWidth, ...props }: SelectProps<string> & Pick<GlassSelectProps, 'tempo' | 'surface'> & { matchWidth?: boolean }) {
  const popup = useGlassPopup({ matchWidth, tempo, surface })
  return (
    <Select {...props}>
      <GlassPopupContext.Provider value={popup}>{children}</GlassPopupContext.Provider>
    </Select>
  )
}

function Trigger({ children, indicator, className, ...props }: ComponentProps<'button'> & { indicator?: ReactNode }) {
  const popup = useContext(GlassPopupContext)
  return (
    <SelectTrigger
      data-slot="select-trigger"
      data-glass-host=""
      className={twMerge('flex h-12 w-full cursor-pointer items-center justify-between rounded-full border border-black/10 bg-white/60 pr-4 pl-5 text-[15px] font-medium text-neutral-900 outline-none select-none focus-visible:ring-2 focus-visible:ring-[#3291FF] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/15 dark:bg-white/10 dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900', className, 'overflow-visible')}
      {...props}
    >
      {popup && <GlassPopupAnchor popup={popup} />}
      {children ?? <SelectValue />}
      {indicator === undefined ? (
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-4 shrink-0 opacity-60">
          <path d="m6 9 6 6 6-6" />
        </svg>
      ) : indicator}
    </SelectTrigger>
  )
}

function Content({ children, className, ...props }: ComponentProps<'div'> & Pick<ComponentProps<typeof SelectContent>, 'align' | 'side' | 'alignOffset' | 'collisionPadding'>) {
  const popup = useContext(GlassPopupContext)
  return (
    <SelectContent
      data-glass-popup=""
      data-glass-skip=""
      sideOffset={12}
      className={twMerge('rounded-3xl p-1.5 text-[15px] text-neutral-900 outline-none data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900', className)}
      {...props}
    >
      <GlassButtonSurface.Provider value="panel">
        {popup && <GlassPopupSurface popup={popup} />}
        {children}
      </GlassButtonSurface.Provider>
    </SelectContent>
  )
}

function List({ children, search }: { children: ReactNode; search?: string }) {
  return (
    <SelectList className={`min-h-0 max-h-72 overflow-y-auto rounded-[18px] outline-none${search ? ' overscroll-contain' : ''}`}>
      {children}
    </SelectList>
  )
}

function Item({ className, ...props }: ComponentProps<'div'> & { value: string; label?: string | undefined; disabled?: boolean | undefined }) {
  return (
    <SelectItem
      className={twMerge('relative flex min-h-10 cursor-pointer items-center rounded-2xl px-3.5 font-medium outline-none select-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[highlighted]:bg-black/8 data-[selected]:font-semibold dark:data-[highlighted]:bg-white/12', className)}
      {...props}
    />
  )
}

function Value({ placeholder, children, ...props }: Omit<ComponentProps<'span'>, 'placeholder'> & { placeholder?: ReactNode }) {
  return (
    <SelectValue {...props}>
      {(state) => children ?? (state.placeholder ? placeholder : state.label)}
    </SelectValue>
  )
}

function Group(props: ComponentProps<'div'>) {
  return <SelectGroup {...props} />
}

function Label({ className = '', ...props }: ComponentProps<'div'>) {
  return <SelectGroupLabel data-glass-item="" className={`px-3.5 pt-2 pb-1 text-xs font-medium opacity-55 select-none ${className}`} {...props} />
}

function Separator({ className = '', ...props }: ComponentProps<'div'>) {
  return <SelectSeparator data-glass-item="" className={`mx-3.5 my-1 h-px bg-current/10 ${className}`} {...props} />
}

export { Root, Trigger, Content, List, Item, Value, Group, Label, Separator }

export function GlassSelect({ label, 'aria-label': ariaLabel, options, value, defaultValue, onValueChange, placeholder, search, empty = 'No results', disabled, name, tempo, surface, className = '' }: GlassSelectProps) {
  const controlled = value !== undefined ? { value } : {}
  const initial = defaultValue !== undefined ? { defaultValue } : {}

  // The search finds an option by its label and by its group's name. UI SDK keeps the text: `query` only
  // follows it, for the letters that stand out. Handed back to it, the highlight comes a letter late, and
  // Enter takes an option that is no longer in the list.
  const [query, setQuery] = useState('')
  const filter = useMemo(() => {
    const groups = new Map(options.map((o) => [o.value, o.group ?? '']))
    return (item: { value: string; label?: string }, typed: string) => !typed.trim() || found(item.label ?? item.value, typed).length > 0 || found(groups.get(item.value) ?? '', typed).length > 0
  }, [options])
  const searching = search ? { onQueryChange: (next: string) => setQuery(next), filter } : {}

  const item = (o: GlassSelectOption, i: number) => (
    <Item
      key={o.value}
      value={o.value}
      label={typeof o.label === 'string' ? o.label : undefined}
      disabled={o.disabled}
      style={{ '--glass-i': i } as CSSProperties}
      className={search ? 'h-10 justify-between gap-3' : 'h-10'}
    >
      {search && typeof o.label === 'string' ? <span className="min-w-0 truncate">{matched(o.label, query)}</span> : o.label}
      {search && (
        <SelectItemIndicator className="shrink-0">
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="size-4">
            <path d="m5 12.5 4.5 4.5L19 7.5" />
          </svg>
        </SelectItemIndicator>
      )}
    </Item>
  )
  // Options of one group, next to each other, under its name. `from` is the turn its first option arrives in, and the name with it; the search field comes before them all.
  const runs: { group?: string; from: number; options: GlassSelectOption[] }[] = []
  options.forEach((o, i) => {
    const last = runs.at(-1)
    if (last && last.group === o.group) last.options.push(o)
    else runs.push({ group: o.group, from: search ? i + 1 : i, options: [o] })
  })
  const list = (
    <List search={search}>
      {runs.map(({ group, from, options }) =>
        group ? (
          <SelectGroup key={`${group} ${options[0].value}`}>
            <Label style={{ '--glass-i': from, '--glass-base': 0.55 } as CSSProperties}>
              {group}
            </Label>
            {options.map((o, i) => item(o, from + i))}
          </SelectGroup>
        ) : (
          options.map((o, i) => item(o, from + i))
        ),
      )}
    </List>
  )

  return (
    <Root
      matchWidth
      surface={surface}
      tempo={tempo}
      {...controlled}
      {...initial}
      {...searching}
      onValueChange={(next: unknown) => onValueChange?.((next as string | null) ?? null)}
      placeholder={placeholder}
      disabled={disabled}
      name={name}
    >
      <div className={`flex w-64 flex-col gap-2 ${className}`}>
        {label && <SelectLabel className="text-sm font-medium text-neutral-900 dark:text-white">{label}</SelectLabel>}
        <Trigger aria-label={ariaLabel} />
      </div>
      <Content>
        {search ? (
          // One content for the glass to carry: the field and the list arrive and leave together.
          <div data-glass-list="">
            <div data-glass-item="" style={{ '--glass-i': 0 } as CSSProperties}>
              <div className="flex h-10 items-center gap-2.5 px-3.5">
                <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-4 shrink-0 opacity-60">
                  <circle cx="11" cy="11" r="7" />
                  <path d="m20 20-4-4" />
                </svg>
                <SelectInput
                  aria-label={search}
                  placeholder={search}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="h-full min-w-0 flex-1 bg-transparent font-medium text-[16px] outline-none placeholder:font-normal placeholder:text-current/60 sm:text-[15px]"
                />
              </div>
              <div aria-hidden className="mx-3.5 mb-1.5 h-px bg-current/10" />
            </div>
            {list}
            {/* On the page at all times, empty while something matches, so that its message is announced: it takes room only with one. */}
            <SelectEmpty className="text-center text-sm opacity-60 not-empty:px-4 not-empty:py-6">{empty}</SelectEmpty>
          </div>
        ) : (
          list
        )}
      </Content>
    </Root>
  )
}

export default GlassSelect
