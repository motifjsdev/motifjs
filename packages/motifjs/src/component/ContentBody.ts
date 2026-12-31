
import { Component } from "./Component";
import { ComponentBase, IBaseProp } from "./componentBase";
import { EventArgs } from "./types";
import { callReported, reportWarning } from "../common/diagnostics";
import { Disposable } from "../disposable/Disposable";


// const ContentBodyCollection = new Map<string, ContentBody>();
const ContentBodyCollectionHandable = new Map<string, ContentBody>();
const changeBodyCollectionHandler = Symbol('changeBodyCollectionHandler')


interface ContentBlockProps {
    target: string
}
export class ContentBlock extends Component<any, ContentBlockProps> {
    constructor(props: IBaseProp<ContentBlockProps>) {
        super(props);


        // var cb = ContentBodyCollectionHandable.get(props.target);
        // if (cb) {
        // } else {
        //         var cb = ContentBodyCollectionHandable.get(props.target);
        //         if (cb) {
        const forward = (control: ComponentBase) => {
            this.motif.trigger('controladded', { control });
            var cb = ContentBodyCollectionHandable.get(this.props.target);
            if (cb) {
                control.motif.options["ownerContentBlock"] = this;
                cb.controls.add(control);
            }
        };
        this.controls.onAdd = forward;
        this.controls.onAddBeforeBuild = forward;
        if (this.childs) {
            try {
                this.controls.add(...this.childs);
            } catch (error) {
                releaseBlock(this);
                throw error;
            }
        }

    }
    public onConfigured(sender: ComponentBase, e: EventArgs): void {

        var cb = ContentBodyCollectionHandable.get(this.props.target);
        if (cb) {
            this.controls.items.forEach(x => { x.motif.options["ownerContentBlock"] = this; });
            for (const x of [...this.controls.items]) callReported(() => { cb!.controls.add(x); }, 'MJX122', 'onConfigured');
        } else {
            this.context.on(changeBodyCollectionHandler, () => {
                var cb = ContentBodyCollectionHandable.get(this.props.target);
                if (cb) {
                    this.controls.items.forEach(x => { x.motif.options["ownerContentBlock"] = this; });
                    cb.controls.add(...this.controls.items);
                }
            });
        }
    }

    public onDisposing(sender: ComponentBase, e: EventArgs): void {
        var cb = ContentBodyCollectionHandable.get(this.props.target);
        if (cb) {
            for (const element of [...cb.controls.items]) {
                if (element.motif.options["ownerContentBlock"] !== this) continue;
                cb.controls.remove(element);
                reportWarning('MJX109', [], element);
            }
        }

    }

}

function releaseBlock(block: ContentBlock): void {
    const cb = ContentBodyCollectionHandable.get(block.props.target);
    for (const child of [...cb?.controls.items ?? []]) {
        if (child.motif.options["ownerContentBlock"] === block) cb!.controls.remove(child);
    }
    block.controls.clear();
    Disposable.prototype.dispose.call(block);
}

interface ContentBodyProps {
    name: string,
    onConfig?: any
}
export class ContentBody extends Component<any, ContentBodyProps> {
    constructor(props: IBaseProp<ContentBodyProps>) {
        super(props);
        ContentBodyCollectionHandable.set(this.props.name, this);
        this.context.fire(changeBodyCollectionHandler);
    }
    onDisposing(sender: Component<any, ContentBodyProps>) {
        if (ContentBodyCollectionHandable.get(this.props.name) === this) {
            ContentBodyCollectionHandable.delete(this.props.name);
        }
    }
}