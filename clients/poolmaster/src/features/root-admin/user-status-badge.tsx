import { enumLabel } from "@poolmaster/shared/display-strings";
import { UserStatus } from "@poolmaster/shared/domain";
import { StatusBadge } from "@/features/shared/ui";

/** An account's status as a badge (#2415): Active, Inactive, or Suspended in the danger tone. */
export function UserStatusBadge({ status }: { status: UserStatus }) {
  return <StatusBadge tone={badgeTone(status)}>{enumLabel("UserStatus", status)}</StatusBadge>;
}

function badgeTone(status: UserStatus): "active" | "inactive" | "danger" {
  switch (status) {
    case UserStatus.ACTIVE:
      return "active";
    case UserStatus.INACTIVE:
      return "inactive";
    case UserStatus.SUSPENDED:
      return "danger";
  }
}
