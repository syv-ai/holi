import { expect, test } from 'vitest'
import { arrangeRail, moveRailKey, saveRail, stepRailKey } from '../rail-order'

const keys = ['meetings', 'board', 'mail', 'front-page', 'apps', 'calendar', 'notes']

test('with nothing saved the rail runs front page, Board, Apps, Mail, Calendar, Meetings, then the rest', () => {
  expect(arrangeRail(keys, [])).toEqual([
    'front-page',
    'board',
    'apps',
    'mail',
    'calendar',
    'meetings',
    'notes',
  ])
})

test('a saved arrangement wins, skips what is gone, and places what is new by default', () => {
  expect(arrangeRail(keys, ['mail', 'gone', 'front-page', 'mail'])).toEqual([
    'mail',
    'front-page',
    'board',
    'apps',
    'calendar',
    'meetings',
    'notes',
  ])
})

test('moving onto a row lands after it going down and before it going up', () => {
  const order = ['a', 'b', 'c', 'd']
  expect(moveRailKey(order, 'a', 'c')).toEqual(['b', 'c', 'a', 'd'])
  expect(moveRailKey(order, 'd', 'b')).toEqual(['a', 'd', 'b', 'c'])
  expect(moveRailKey(order, 'a', 'missing')).toEqual(order)
})

test('a step moves one place and stops at either end', () => {
  const order = ['a', 'b', 'c']
  expect(stepRailKey(order, 'b', -1)).toEqual(['b', 'a', 'c'])
  expect(stepRailKey(order, 'b', 1)).toEqual(['a', 'c', 'b'])
  expect(stepRailKey(order, 'a', -1)).toEqual(order)
  expect(stepRailKey(order, 'c', 1)).toEqual(order)
})

test('saving keeps the place of a destination this vault does not have', () => {
  expect(saveRail(['b', 'a'], ['a', 'meetings', 'b'])).toEqual(['b', 'a', 'meetings'])
})
