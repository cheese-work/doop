import type { AskPair } from '../lib/askCrops'

export function AskPictures({ pair }: { pair: AskPair }) {
  return (
    <>
      <div className="grid gap-2 pt-2 max-md:grid-cols-2">
        {(['before', 'after'] as const).map((side) => {
          const name = side === 'before' ? 'Before' : 'After'
          return (
            <figure key={name}>
              <figcaption className="text-caption">{name}</figcaption>
              <img
                className="h-24 w-full rounded-control border border-line-soft object-contain max-md:h-16"
                alt={name}
                src={`data:image/png;base64,${pair[side].png}`}
              />
            </figure>
          )
        })}
      </div>
      {pair.before.png === pair.after.png && <p>No visible change</p>}
    </>
  )
}
