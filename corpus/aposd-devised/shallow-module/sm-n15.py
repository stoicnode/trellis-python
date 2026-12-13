"""Pricing formulas entered by account managers."""

import operator
import re

_TOKEN = re.compile(r"\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|(\S))")
_OPERATORS = {
    "+": (1, operator.add),
    "-": (1, operator.sub),
    "*": (2, operator.mul),
    "/": (2, operator.truediv),
}
_FUNCTIONS = {"min": min, "max": max, "sum": sum}


class _FormulaEngine:
    """Compiles formula text to stack instructions and executes them."""

    def __init__(self, source):
        self._source = source
        self._tokens = _TOKEN.findall(source)
        self._position = 0
        self._program = []
        self.names = set()
        self._expression(0)
        if self._position < len(self._tokens):
            self._fail("unexpected %r" % self._symbol())

    def run(self, values):
        stack = []
        for code, argument in self._program:
            if code == "push":
                stack.append(argument)
            elif code == "load":
                stack.append(float(values[argument]))
            elif code == "negate":
                stack.append(-stack.pop())
            elif code == "binary":
                right = stack.pop()
                stack.append(argument(stack.pop(), right))
            else:
                function, count = argument
                arguments = stack[len(stack) - count:]
                del stack[len(stack) - count:]
                stack.append(function(arguments))
        return stack[0]

    def _fail(self, problem):
        raise ValueError("%s in formula %r" % (problem, self._source))

    def _symbol(self):
        if self._position < len(self._tokens):
            return self._tokens[self._position][2]
        return ""

    def _expect(self, symbol):
        if self._symbol() != symbol:
            self._fail("expected %r" % symbol)
        self._position += 1

    def _expression(self, minimum):
        self._operand()
        while self._symbol() in _OPERATORS and _OPERATORS[self._symbol()][0] >= minimum:
            precedence, function = _OPERATORS[self._symbol()]
            self._position += 1
            self._expression(precedence + 1)
            self._program.append(("binary", function))

    def _operand(self):
        if self._position == len(self._tokens):
            self._fail("unexpected end")
        number, name, symbol = self._tokens[self._position]
        self._position += 1
        if number:
            self._program.append(("push", float(number)))
        elif name and self._symbol() == "(":
            if name not in _FUNCTIONS:
                self._fail("unknown function %r" % name)
            count = 0
            while count == 0 or self._symbol() == ",":
                self._position += 1
                self._expression(0)
                count += 1
            self._expect(")")
            self._program.append(("call", (_FUNCTIONS[name], count)))
        elif name:
            self.names.add(name)
            self._program.append(("load", name))
        elif symbol == "-":
            self._operand()
            self._program.append(("negate", None))
        elif symbol == "(":
            self._expression(0)
            self._expect(")")
        else:
            self._fail("unexpected %r" % symbol)


class PriceFormula:
    """A formula that computes a price from named inputs."""

    def __init__(self, source):
        self._engine = _FormulaEngine(source)

    def inputs(self):
        return sorted(self._engine.names)

    def evaluate(self, **values):
        """Return the formula's value for the given inputs."""
        return self._engine.run(values)
