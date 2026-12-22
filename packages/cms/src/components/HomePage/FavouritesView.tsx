import type { NavigationEntry } from "@corabase/cms-types";
import { Link } from "react-router";
import { Chip, cls, Collapse, IconButton, iconSize, StarIcon } from "@corabase/ui";
import { useTranslation, useUserConfigurationPersistence } from "@corabase/app";
import { useNavigationStateController } from "../../hooks/navigation/contexts/NavigationStateContext";

function NavigationChip({ entry }: { entry: NavigationEntry }) {

    const { t } = useTranslation();
    const userConfigurationPersistence = useUserConfigurationPersistence();

    if (!userConfigurationPersistence)
        return null;

    const favourite = userConfigurationPersistence.favouritePaths.includes(entry.slug);
    const onIconClick = (e: React.SyntheticEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (favourite) {
            userConfigurationPersistence.setFavouritePaths(
                userConfigurationPersistence.favouritePaths.filter(p => p !== entry.slug)
            );
        } else {
            userConfigurationPersistence.setFavouritePaths(
                [...userConfigurationPersistence.favouritePaths, entry.slug]
            );
        }
    };
    // Two controls side by side: the link covers the chip, so a click anywhere
    // but on the star opens the entry. The star inside a clickable chip was an
    // icon in a button, which the keyboard cannot reach.
    return <Chip
        className="relative cursor-pointer hover:bg-surface-raised-hover"
        icon={<IconButton
            aria-label={favourite ? t("remove_from_favourites") : t("add_to_favourites")}
            className="relative z-10 w-auto !h-auto min-w-0 min-h-0 p-0"
            onClick={onIconClick}>
            <StarIcon
                size={iconSize.small}
                className={favourite ? "text-secondary" : "text-surface-400 dark:text-surface-500"}/>
        </IconButton>
        }>
        <Link
            to={entry.url}
            className={cls("text-inherit dark:text-inherit visited:text-inherit dark:visited:text-inherit hover:text-inherit dark:hover:text-inherit",
                // The focus ring is the chip's, as its click area is.
                "after:absolute after:inset-0 after:rounded-md",
                "focus-visible:ring-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary")}>
            {entry.name}
        </Link>
    </Chip>;
}

export function FavouritesView({ hidden }: { hidden: boolean }) {

    const navigationStateController = useNavigationStateController();
    const userConfigurationPersistence = useUserConfigurationPersistence();

    if (!userConfigurationPersistence)
        return null;

    const favouriteCollections = (userConfigurationPersistence?.favouritePaths ?? [])
        .map((path) => navigationStateController.topLevelNavigation?.navigationEntries.find((entry) => entry.slug === path))
        .filter(Boolean) as NavigationEntry[];

    return <Collapse in={favouriteCollections.length > 0}>
        <div className="flex flex-row flex-wrap gap-2 pb-2 min-h-[32px]">
            {favouriteCollections.map((entry) => <NavigationChip key={entry.slug}
                entry={entry}/>)}
        </div>
    </Collapse>;
}
