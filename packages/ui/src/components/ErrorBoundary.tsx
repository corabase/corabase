
import React, { ErrorInfo, PropsWithChildren } from "react";

import { AlertCircleIcon, ShieldAlertIcon, RefreshCwIcon, ArrowLeftIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { iconSize } from "../icons/Icon";
import { Typography } from "./Typography";
import { Button } from "./Button";
import { cls } from "../util";
import { isChunkLoadError } from "../util/lazy_chunk";
import { UiLabelsContext, type UiLabels } from "../hooks/UiLabelsContext";

/**
 * Checks whether the error message relates to missing permissions or
 * authorization failures. Used to show a friendlier message in fullPage mode.
 */
function isPermissionError(error: Error | null): boolean {
    if (!error) return false;
    const msg = error.message?.toLowerCase() ?? "";
    const code = (error as { code?: string }).code?.toLowerCase() ?? "";
    return msg.includes("permission")
        || msg.includes("insufficient")
        || msg.includes("unauthorized")
        || msg.includes("forbidden")
        || msg.includes("access denied")
        || code === "permission_denied"
        || code === "insufficient_permissions"
        || (error as { status?: number }).status === 403;
}

export interface ErrorBoundaryProps {
    /**
     * When true, renders a full-page centered error screen instead of the
     * compact inline error. Intended for wrapping top-level app roots or
     * major route sections.
     */
    fullPage?: boolean;
    /**
     * Optional callback invoked when the user clicks "Try again". If provided,
     * the boundary resets its error state and calls this handler. If omitted,
     * the "Try again" button resets the boundary state, re-mounting children.
     */
    onReset?: () => void;
}

interface ErrorBoundaryState {
    error: Error | null;
    /** Without a connection when it failed: a screen that did not load is then no sign of a new version. */
    offline: boolean;
    showDetails: boolean;
}

export class ErrorBoundary extends React.Component<PropsWithChildren<ErrorBoundaryProps>, ErrorBoundaryState> {
    constructor(props: PropsWithChildren<ErrorBoundaryProps>) {
        super(props);
        this.state = { error: null,
offline: false,
showDetails: false };
    }

    static getDerivedStateFromError(error: Error) {
        return { error,
offline: typeof navigator !== "undefined" && navigator.onLine === false };
    }

    componentDidCatch(error: Error, _errorInfo: ErrorInfo) {
        console.error(error);
    }

    private handleReset = () => {
        this.setState({ error: null,
showDetails: false });
        this.props.onReset?.();
    };

    private handleReload = () => {
        window.location.reload();
    };

    private toggleDetails = () => {
        this.setState(prev => ({ showDetails: !prev.showDetails }));
    };

    render() {
        if (this.state.error) {
            return (
                <UiLabelsContext.Consumer>
                    {labels => this.props.fullPage ? this.renderFullPage(labels) : this.renderInline(labels)}
                </UiLabelsContext.Consumer>
            );
        }

        return this.props.children;
    }

    private renderInline(labels: UiLabels) {
        // The one error a user can fix themselves. A deploy replaces the hashed
        // chunk files, so a tab opened before it cannot load any lazy view it
        // has not already fetched; the browser's raw message ("Failed to fetch
        // dynamically imported module: …") reads as a broken build.
        const isStaleChunk = isChunkLoadError(this.state.error);
        return (
            <div className="flex flex-col m-2 items-start">
                <div className="flex items-center m-2">
                    {isStaleChunk
                        ? <RefreshCwIcon className={"text-text-secondary dark:text-text-secondary-dark"}
                                         size={iconSize.small}/>
                        : <AlertCircleIcon className={"text-red-500 dark:text-red-400"} size={iconSize.small}/>}
                    <div className="ml-4">{isStaleChunk ? (this.state.offline ? labels.offlineScreen : labels.newVersionAvailable) : labels.error}</div>
                </div>
                <Typography variant={"caption"}>
                    {isStaleChunk
                        ? (this.state.offline ? labels.offlineScreenDescription : labels.newVersionDescription)
                        : this.state.error?.message ?? labels.seeErrorInConsole}
                </Typography>
                {isStaleChunk && <Button variant="outlined"
                                         color="neutral"
                                         size="small"
                                         className="mt-3 ml-2"
                                         startIcon={<RefreshCwIcon/>}
                                         onClick={this.handleReload}>
                    {labels.reload}
                </Button>}
            </div>
        );
    }

    private renderFullPage(labels: UiLabels) {
        const { error, offline, showDetails } = this.state;
        const isPermission = isPermissionError(error);
        // Neither a fault nor a denial: the app is fine, this tab is behind it.
        const isStaleChunk = !isPermission && isChunkLoadError(error);

        const Icon = isPermission ? ShieldAlertIcon : isStaleChunk ? RefreshCwIcon : AlertCircleIcon;
        const title = isPermission
            ? labels.accessDenied
            : isStaleChunk
                ? (offline ? labels.offlineScreen : labels.newVersionAvailable)
                : labels.somethingWentWrong;
        const description = isPermission
            ? labels.accessDeniedDescription
            : isStaleChunk
                ? (offline ? labels.offlineScreenDescription : labels.newVersionDescription)
                : labels.somethingWentWrongDescription;

        return (
            <div className={cls(
                "flex items-center justify-center min-h-[400px] h-full w-full",
                "bg-surface-sheet"
            )}>
                <div className="flex flex-col items-center max-w-md px-6 py-10 text-center">
                    <div className={cls(
                        "flex items-center justify-center w-14 h-14 rounded-xl mb-6",
                        isPermission
                            ? "bg-amber-100 dark:bg-amber-900/30"
                            : isStaleChunk
                                ? "bg-surface-raised"
                                : "bg-red-100 dark:bg-red-900/30"
                    )}>
                        <Icon
                            size={28}
                            className={isPermission
                                ? "text-amber-600 dark:text-amber-400"
                                : isStaleChunk
                                    ? "text-text-secondary dark:text-text-secondary-dark"
                                    : "text-red-500 dark:text-red-400"}
                        />
                    </div>

                    <Typography variant={"h6"}
                                className="text-text-primary dark:text-text-primary-dark mb-2">
                        {title}
                    </Typography>

                    <Typography variant={"body2"}
                                className="text-text-secondary dark:text-text-secondary-dark mb-8">
                        {description}
                    </Typography>

                    <div className="flex gap-3">
                        {/* React caches a `lazy()` rejection: re-mounting the
                            children re-throws without re-running the import, so
                            "Try again" cannot recover a missing chunk. */}
                        {!isStaleChunk && <Button
                            variant="outlined"
                            color="neutral"
                            size="medium"
                            startIcon={<ArrowLeftIcon/>}
                            onClick={this.handleReset}
                        >
                            {labels.tryAgain}
                        </Button>}
                        <Button
                            variant="filled"
                            color="primary"
                            size="medium"
                            startIcon={<RefreshCwIcon/>}
                            onClick={this.handleReload}
                        >
                            {labels.reloadPage}
                        </Button>
                    </div>

                    {/* For a stale chunk the message *is* the description
                        above; repeating it under a disclosure adds nothing. */}
                    {!isStaleChunk && error?.message && (
                        <div className="mt-8 w-full">
                            <button
                                onClick={this.toggleDetails}
                                className={cls(
                                    "flex items-center gap-1 mx-auto text-xs",
                                    "text-text-disabled dark:text-text-disabled-dark",
                                    "hover:text-text-secondary dark:hover:text-text-secondary-dark",
                                    "transition-colors cursor-pointer bg-transparent border-none p-0"
                                )}
                            >
                                {labels.technicalDetails}
                                {showDetails
                                    ? <ChevronUpIcon size={14}/>
                                    : <ChevronDownIcon size={14}/>}
                            </button>
                            {showDetails && (
                                <div className={cls(
                                    "mt-3 p-3 rounded-lg text-left text-xs",
                                    "bg-surface-field",
                                    "text-text-secondary dark:text-text-secondary-dark",
                                    "font-mono break-all"
                                )}>
                                    {error.message}
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        );
    }
}
