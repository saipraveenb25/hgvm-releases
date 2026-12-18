import slang.runtime;

export public class Counter
{
    public int value;

    [host]
    export public __init(int start) { value = start; }
}

[host]
export public void increment(Counter counter)
{
    counter.value += 1;
}
