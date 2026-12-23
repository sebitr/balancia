# The entry dialog's tests wait for it to close

Branch: `fix/dialog-close-test-timing`

They looked 450 ms after the click for an exit that takes 380, and failed on a
busy machine, a different one each time.
