'use no memo'

import { type DataGridFeatures } from '@/components/ui/data-grid/data-grid'
import { DataGridColumnHeader } from '@/components/ui/data-grid/data-grid-column-header'
import { type ColumnDef } from '@tanstack/react-table'

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/cn'
import {
  ACTIVITY_LEVEL_LABELS,
  channelLabel,
  clockTime,
  entryText,
  fullTime,
  type ActivityChannel,
  type ActivityEntry,
} from '@/state/activity'

import { ChannelTag } from './channel-mark'
import { LogDetail } from './log-detail'
import { LEVEL_RANK, LevelBadge } from './log-table'

export type ChannelFilterMode = 'only' | 'hide'

function ChannelCell({
  channel,
  onFilter,
}: {
  channel: ActivityChannel
  onFilter: (channel: ActivityChannel, mode: ChannelFilterMode) => void
}) {
  const label = channelLabel(channel)
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="flex min-w-0">
          <ChannelTag channel={channel} />
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onSelect={() => onFilter(channel, 'only')}>Only {label}</ContextMenuItem>
        <ContextMenuItem onSelect={() => onFilter(channel, 'hide')}>Hide {label}</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

export function outputDetail(entry: ActivityEntry) {
  return (
    <LogDetail
      id={entry.id}
      fields={[
        {
          label: 'Time',
          value: (
            <time dateTime={entry.at} className="tabular-nums">
              {fullTime(entry.at)}
            </time>
          ),
        },
        { label: 'Channel', value: <ChannelTag channel={entry.channel} /> },
        { label: 'Level', value: ACTIVITY_LEVEL_LABELS[entry.level] },
        {
          label: 'Vault',
          value:
            entry.remote === undefined ? (
              <span className="text-muted-foreground">None</span>
            ) : (
              <span className="font-mono text-xs">{entry.remote}</span>
            ),
        },
      ]}
      detail={entry.detail}
      raw={entry}
      copyText={entryText(entry)}
    />
  )
}

export function createOutputColumns({
  onChannelFilter,
}: {
  onChannelFilter: (channel: ActivityChannel, mode: ChannelFilterMode) => void
}): ColumnDef<DataGridFeatures, ActivityEntry>[] {
  return [
    {
      id: 'time',
      accessorFn: (entry) => entry.id,
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => (
        <time dateTime={row.original.at} className="font-mono text-xs tabular-nums">
          {clockTime(row.original.at)}
        </time>
      ),
      size: 88,
      meta: {
        headerTitle: 'Time',
        skeleton: <Skeleton className="h-4 w-16" />,
      },
    },
    {
      id: 'channel',
      accessorFn: (entry) => channelLabel(entry.channel),
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => <ChannelCell channel={row.original.channel} onFilter={onChannelFilter} />,
      size: 112,
      meta: {
        headerTitle: 'Channel',
        skeleton: <Skeleton className="h-4 w-16" />,
      },
    },
    {
      id: 'level',
      accessorFn: (entry) => LEVEL_RANK[entry.level],
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => <LevelBadge level={row.original.level} />,
      size: 96,
      meta: {
        headerTitle: 'Level',
        skeleton: <Skeleton className="h-5 w-14 rounded-full" />,
      },
    },
    {
      id: 'message',
      accessorKey: 'message',
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) => (
        <span
          className={cn(
            'block truncate font-mono text-xs',
            row.original.level === 'error' && 'text-destructive',
          )}
        >
          {row.original.message}
        </span>
      ),
      size: 400,
      enableSorting: false,
      meta: {
        headerTitle: 'Message',
        skeleton: <Skeleton className="h-4 w-64" />,
      },
    },
    {
      id: 'vault',
      accessorFn: (entry) => entry.remote ?? '',
      header: ({ column }) => <DataGridColumnHeader column={column} />,
      cell: ({ row }) =>
        row.original.remote === undefined ? (
          <span className="type-label">None</span>
        ) : (
          <span className="type-caption block truncate font-mono">{row.original.remote}</span>
        ),
      size: 200,
      meta: {
        headerTitle: 'Vault',
        skeleton: <Skeleton className="h-4 w-28" />,
      },
    },
  ]
}
