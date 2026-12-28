# Nothing passes between groups that should not

Branch: `claude/admiring-cannon-v5o1gz`

An audit of every query, route and store for anything shown across groups or
accounts. No way was found to open another group by its id. These were, and
are closed here:

- Somebody who had left a group still saw its latest entry, live, on their
  profile, and what the group was called now, beside a mute, an API key or an
  assistant.
- An API key or an assistant pinned to one group read what its owner had bought
  in their others, through the learned categories.
- Somebody who had left could still have their payment details shown to it.
- On a shared browser, a session that ended without signing out left its pages
  and its groups to the next account, and a comment not sent yet stayed in the
  field.
- Notifications, reminders and the activity API used the account's name where
  the group knows the person by another.

Left as they are, because each is a decision: whether any member may put an
email on a guest's place, whether payment details typed on a guest's link
should follow without a question into the account that claims it, and whether
the mobile API should go on telling members each other's account ids.
