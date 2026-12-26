import { CircleUserIcon, cls, defaultBorderMixin } from "@corabase/ui";
import { User } from "@corabase/types";
import { useTranslation } from "../hooks/useTranslation";

/**
 * Component to render a single user with name and email
 */
export function UserDisplay({
    user
}: { user: User | null }) {
    const { t } = useTranslation();
    if (!user) {
        return <span className={cls("italic", "text-text-disabled dark:text-text-disabled-dark", "text-sm")}>{t("user_not_set")}</span>;
    }

    const avatarSizeClass = "w-6 h-6";

    return (
        <div className={cls(
            "inline-flex items-center gap-4 px-2 py-1 rounded-xl text-left max-w-full overflow-hidden",
            "bg-surface-raised",
            "border",
            defaultBorderMixin
        )}>
            {user.photoURL ? (
                <img
                    src={user.photoURL}
                    alt={user.displayName || user.email || t("user")}
                    className={cls(
                        "rounded-full object-cover",
                        avatarSizeClass
                    )}
                />
            ) : (
                <CircleUserIcon
                    className={cls(
                        "text-text-secondary dark:text-text-secondary-dark",
                        avatarSizeClass
                    )}
                />
            )}
            <div className="flex flex-col min-w-0">
                <span dir="auto" className={cls("font-regular truncate text-left", "text-sm")}>
                    {user.displayName || user.email || "-"}
                </span>
                {user.displayName && user.email && (
                    <span className={cls("text-text-secondary dark:text-text-secondary-dark truncate",
                        "text-xs"
                    )}>
                        {user.email}
                    </span>
                )}
            </div>
        </div>
    );
}
