# Searching from Home also finds transactions, in every group you are in

Branch: `fix/home-search-transactions`

The ⌘K palette only searched transactions inside a group; from Home a search
for a word in an expense title found nothing. From Home it now reads a short
page of the matching transactions of each of the reader's open groups (three a
group, eight in all), one section per group, as the list's own search would.
