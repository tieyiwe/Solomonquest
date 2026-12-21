-- chat-direct-channels.sql
-- One 1:1 conversation per pair of people in a school.
--
-- "Message" on the Users list, the people cards and the rosters opens the
-- conversation of the two people in the school, or starts it. Starting it
-- looked for an existing one and then inserted, so two clicks (or two tabs,
-- or two servers) at the same moment each made a conversation, and the pair
-- ended up with several. chat_channels.direct_key is "<school id>:<user id>:<user id>"
-- (the two ids in order; "platform" for a super admin's conversations without
-- a school) and only one direct channel may have a given key.
--
-- Existing conversations: the oldest direct channel of each pair in each
-- school gets its key; any later duplicates keep none (they stay readable,
-- and "Message" opens the oldest). Safe to run twice.

alter table public.chat_channels add column if not exists direct_key text;

with pairs as (
  select c.id, c.created_at,
         coalesce(c.school_id::text, 'platform') || ':' ||
           string_agg(lower(m.user_id::text), ':' order by lower(m.user_id::text) collate "C") as k
  from public.chat_channels c
  join public.chat_channel_members m on m.channel_id = c.id
  where c.type = 'direct' and c.direct_key is null
  group by c.id, c.created_at, c.school_id
  having count(*) = 2
), firsts as (
  select distinct on (k) id, k from pairs order by k, created_at, id
)
update public.chat_channels c
   set direct_key = f.k
  from firsts f
 where c.id = f.id
   and not exists (select 1 from public.chat_channels x where x.direct_key = f.k);

create unique index if not exists chat_channels_direct_key_idx
  on public.chat_channels (direct_key) where direct_key is not null;
