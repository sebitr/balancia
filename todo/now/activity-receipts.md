# Show receipts being added and removed by an assistant in Activity

Branch: `feat/activity-receipts`

See: `src/modules/attachments/service.ts`, `src/modules/expenses/service.ts`, `docs/ai-agents.md`

An assistant could attach and remove receipts (#584) without a line in the group's history, and an edit that only added a photo through the entry form read as an edit that changed nothing. Attaching now writes the same "edited the receipts" line a removal does (#583), saying "via an AI assistant" when one did it; `balancia_remove_receipt` goes through the removal that writes it; and saving a form that linked a new upload says the receipts moved.
