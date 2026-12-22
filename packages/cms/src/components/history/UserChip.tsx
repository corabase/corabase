import { User } from "@corabase/types";
import { Chip, Tooltip } from "@corabase/ui";
import { useTranslation } from "@corabase/app";

export function UserChip({ user }: { user: User }) {
    const { t } = useTranslation();
    return (
        <Tooltip title={user.email ?? user.uid}>
            <Chip size={"small"} className={"flex items-center"}>
                {user.photoURL && <img
                    className={"rounded-full w-6 h-6 mr-2"}
                    src={user.photoURL} alt={user.displayName ?? t("user_picture")}/>}
                <span>{user.displayName ?? user.email ?? user.uid}</span>
            </Chip>
        </Tooltip>
    );
}
