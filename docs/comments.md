# Comments

At the foot of every expense and every income, the people in the group can
write to each other about it: "was this for both nights?", under the hotel
rather than in a chat where nobody finds it again.

## What there is

- **Everybody in the group reads and writes**, a guest who joined by link
  included. An archived group is read only.
- **Edit your own.** It then says "edited". **Delete your own**; the group's
  owner can delete anybody's. A deletion carries Undo, for whoever deleted it:
  an author does not bring back what the owner took down.
- **Mention** somebody by typing `@` and their name. **Reply**, which repeats
  what it answers above the answer. **React** with one of twelve emoji.
- **Oldest first**, under the day in the group's own time zone.
- A comment never changes an amount, and is not in the group's Activity, which
  stays a list of what changed.

Repayments have none for now.

## Who is told

| Who                                    | In the app and by push      | By email, if unread |
| -------------------------------------- | --------------------------- | ------------------- |
| Somebody the comment mentions          | "mentioned you"             | Yes                 |
| Whoever wrote the comment it answers   | "replied to your comment"   | Yes                 |
| Everybody who paid or shares the entry | "commented on Hotel Alfama" | No                  |

Each person once per comment, for the first reason that fits. An edit tells
only people it names for the first time. Reactions tell nobody. The author is
never told, a guest cannot be, and a muted group stays silent. **Comments** is
a switch of its own in Settings → Notifications.

The notification says who and on what, and never the words: a comment can be
edited or deleted, and a copy on a lock screen cannot. The email names the
person and the group only ([notifications.md](notifications.md#emailed-while-it-waits)).
Opening the entry marks its comments' notifications as read. Deleting a comment
removes the ones nobody has read, and Undo puts them back in the inbox without
a second push.

## How it is kept

`expense_comments` and `expense_comment_reactions`, in `src/modules/comments/`.

- **People are places in the group**, not accounts, as everywhere else a guest
  can act. A mention is stored as `<@participant-id>` inside the text, so it
  names whoever it named after they change their name.
- **A place merged into another** is read as the place that was kept, with
  `participants.merged_into_id`, and its rows stay where they are. So neither a
  merge nor its Undo has anything to do here.
- **The page makes the id** of a new comment, and a send repeated after an
  answer that never came back adds nothing the second time.
- **Deleting hides.** The maintenance sweep removes for good what was deleted
  more than thirty days ago.
- **500 comments** on one entry, 2,000 characters each.
- **A native client** reads and writes them over
  [the mobile API](mobile-api.md#comments), by the same rules.

What others write appears on an open page by itself: it asks every twenty
seconds, while it is the page being looked at, and when the reader comes back
to it. This is not the button of [live-updates.md](live-updates.md), which
offers changes so that figures never move under somebody reading them; a new
line at the end of a conversation moves nothing.

## What is not there

- **Offline**, comments can be read and not sent. The text stays in the field.
- **Exports, cloud backups and a group's earlier versions** leave them out, so
  a group restored from one comes back without its comments. A backup of the
  whole database has them ([backup-and-restore.md](backup-and-restore.md)).
- **API keys and AI assistants** cannot reach them.
