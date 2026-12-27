import { act } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VirtualList } from './VirtualList'

afterEach(cleanup)

function setup(count = 10_000, onRangeChange = vi.fn()) {
  const renderItem = vi.fn((i: number) => <span>Row {i}</span>)
  const utils = render(<VirtualList itemCount={count} itemHeight={50} fallbackHeight={500} overscan={5} renderItem={renderItem} onRangeChange={onRangeChange} ariaLabel="Rows" />)
  const scroller = utils.container.querySelector<HTMLElement>('.vlist')!
  return { ...utils, scroller, renderItem, onRangeChange }
}

const rendered = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('[data-index]')].map((e) => Number(e.dataset['index']))

describe('VirtualList', () => {
  it('renders only the visible rows plus overscan for 10,000 items', () => {
    const { container, onRangeChange } = setup()
    const idx = rendered(container)
    // 500px / 50px = 10 visible (+1 partial) + 5 overscan below.
    expect(idx[0]).toBe(0)
    expect(idx.length).toBe(16)
    expect(container.querySelector('[role="list"]')!.getAttribute('style')).toContain('height: 500000px')
    expect(onRangeChange).toHaveBeenLastCalledWith(0, 11)
  })

  it('renders the new window after scrolling and reports the visible range', () => {
    const { container, scroller, onRangeChange } = setup()
    act(() => {
      scroller.scrollTop = 250_000
      fireEvent.scroll(scroller)
    })
    const idx = rendered(container)
    expect(idx[0]).toBe(4995)
    expect(idx.at(-1)).toBe(5015)
    expect(idx.length).toBe(21)
    expect(onRangeChange).toHaveBeenLastCalledWith(5000, 5011)
  })

  it('does not re-render when scrolling within the same row', () => {
    const { scroller, renderItem } = setup()
    const calls = renderItem.mock.calls.length
    act(() => {
      scroller.scrollTop = 20
      fireEvent.scroll(scroller)
    })
    expect(renderItem.mock.calls.length).toBe(calls)
  })

  it('positions rows with transforms at index * height', () => {
    const { container } = setup(100)
    const row = container.querySelector<HTMLElement>('[data-index="3"]')!
    expect(row.style.transform).toBe('translateY(150px)')
    expect(row.style.height).toBe('50px')
  })

  it('clamps to the end of a short list', () => {
    const { container } = setup(3)
    expect(rendered(container)).toEqual([0, 1, 2])
  })
})
